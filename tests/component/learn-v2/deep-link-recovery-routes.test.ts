import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, nextTick, provide, reactive, ref } from 'vue'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import { flushPromises } from '@vue/test-utils'
import { CONVEX_INJECTION_KEY } from '@convex-vue/core'
import { getFunctionName } from 'convex/server'
import { convexTest } from 'convex-test'
import { api, internal } from '~~/convex/_generated/api'
import type { Id } from '~~/convex/_generated/dataModel'
import schema from '~~/convex/schema'
import { installSignedOutRedirect } from '~/plugins/auth-redirect.client'

const OWNER_IDENTITY = { tokenIdentifier: 'https://auth.example.com|b7-owner', name: 'Owner Learner' }
const FOREIGN_IDENTITY = { tokenIdentifier: 'https://auth.example.com|b7-foreign', name: 'Foreign Learner' }
const FOREIGN_SECRET_TITLE = 'Secret Foreign Quantum Exam Plan'
const FOREIGN_SECRET_OUTCOME = 'Secret Foreign Adaptive Proof'

const routeState = reactive({
  params: { learningVoidId: '', sessionId: '', threadId: '' } as Record<string, string>,
  query: {} as Record<string, string | undefined>,
  hash: '',
})

const v2Allowed = ref(true)
const adaptiveAllowed = ref(true)
const isOnline = ref(true)
const recordedQueries: Array<{ name: string, args: unknown }> = []
const recordedQueryErrors: Array<{ name: string, error: Error }> = []
let transientFailureFor: ((name: string, args: unknown) => Error | null) | null = null
let redactServerErrorsLikeProduction = false

function toClientWireError(name: string, cause: unknown): Error {
  if (redactServerErrorsLikeProduction) {
    return new Error(`[CONVEX Q(${name})] [Request ID: req_prod_redacted] Server Error\nCalled by client`)
  }
  return cause instanceof Error ? cause : new Error(String(cause))
}

type ServerRunner = {
  query: (reference: never, args: unknown) => Promise<unknown>
  mutation: (reference: never, args: unknown) => Promise<unknown>
}

let activeServer: ServerRunner | null = null

mockNuxtImport('useRoute', () => () => routeState)
mockNuxtImport('useLearnV2Access', () => () => ({ allowed: v2Allowed, checkingAccess: ref(false) }))
mockNuxtImport('useLearnAdaptiveAccess', () => () => ({
  allowed: adaptiveAllowed,
  checkingAccess: ref(false),
  fallbackRoute: ref({ name: 'app-learn', href: '/app/learn', label: 'Back to Learn' }),
}))
mockNuxtImport('useOnlineStatus', () => () => ({ isOnline }))
mockNuxtImport('useConvexQuery', () => (reference: never, args: unknown) => {
  const name = getFunctionName(reference)
  recordedQueries.push({ name, args: toValue(args as never) })
  return { data: ref(null), pending: ref(false), error: ref(null), refresh: async () => {} }
})
mockNuxtImport('useConvexMutation', () => () => ({ mutate: vi.fn().mockResolvedValue({ kind: 'ok' }) }))
mockNuxtImport('useConvexAction', () => () => ({ mutate: vi.fn().mockResolvedValue({ ok: true }) }))
mockNuxtImport('useConvex', () => () => ({
  query: (reference: never, args: unknown) => {
    const name = getFunctionName(reference)
    recordedQueries.push({ name, args })
    return activeServer!.query(reference, args)
  },
  mutation: (reference: never, args: unknown) => activeServer!.mutation(reference, args),
  onUpdate: (reference: never, args: unknown, onValue: (value: unknown) => void, onError?: (err: Error) => void) => {
    let alive = true
    const name = getFunctionName(reference)
    recordedQueries.push({ name, args })
    const injected = transientFailureFor?.(name, args)
    if (injected) {
      queueMicrotask(() => { if (alive) onError?.(injected) })
      return () => { alive = false }
    }
    void activeServer!.query(reference, args).then(
      (value) => { if (alive) onValue(value) },
      (cause) => {
        const error = toClientWireError(name, cause)
        recordedQueryErrors.push({ name, error })
        if (alive) onError?.(error)
      },
    )
    return () => { alive = false }
  },
}))

function createInjectedConvexClient() {
  return {
    onUpdate: (reference: never, args: unknown, onValue: (value: unknown) => void, onError?: (err: Error) => void) => {
      let alive = true
      const name = getFunctionName(reference)
      recordedQueries.push({ name, args })
      const injected = transientFailureFor?.(name, args)
      if (injected) {
        queueMicrotask(() => { if (alive) onError?.(injected) })
        return () => { alive = false }
      }
      void activeServer!.query(reference, args).then(
        (value) => { if (alive) onValue(value) },
        (cause) => {
          const error = toClientWireError(name, cause)
          recordedQueryErrors.push({ name, error })
          if (alive) onError?.(error)
        },
      )
      return () => { alive = false }
    },
  }
}

async function mountWithRealConvexClient(PageComponent: object, route: string, stubs: Record<string, unknown> = {}) {
  const client = createInjectedConvexClient()
  const Host = defineComponent({
    setup() {
      provide(CONVEX_INJECTION_KEY, client as never)
      return () => h(PageComponent as never)
    },
  })
  const wrapper = await mountSuspended(Host, { route, global: { stubs } })
  await flushPromises()
  await nextTick()
  return wrapper
}

interface SeededFixture {
  owner: ServerRunner
  ownedVoidId: Id<'learningVoids'>
  ownedSessionId: Id<'studySessions'>
  ownedThreadId: Id<'learningThreads'>
  missingVoidId: Id<'learningVoids'>
  missingSessionId: Id<'studySessions'>
  missingThreadId: Id<'learningThreads'>
  foreignVoidId: Id<'learningVoids'>
  foreignSessionId: Id<'studySessions'>
  foreignThreadId: Id<'learningThreads'>
  v1CourseId: Id<'courses'>
}

const assessment = {
  version: 'learn-v2.assessment.v1' as const,
  kind: 'machine_checkable' as const,
  responseFormat: 'short_text' as const,
  instructions: 'Answer concisely.',
  passingScorePercent: 80 as const,
  criteria: [{ key: 'correct', description: 'Accurate explanation.', weightPercent: 100 }],
}

async function seedFixture(): Promise<SeededFixture> {
  const t = convexTest(schema, import.meta.glob('/convex/**/*.ts'))
  const owner = t.withIdentity(OWNER_IDENTITY)
  const foreign = t.withIdentity(FOREIGN_IDENTITY)

  await owner.mutation(api.users.upsertUser, {})
  await foreign.mutation(api.users.upsertUser, {})
  await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: OWNER_IDENTITY.tokenIdentifier, enabled: true })
  await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: FOREIGN_IDENTITY.tokenIdentifier, enabled: true })
  await t.run(async (ctx) => {
    for (const tokenIdentifier of [OWNER_IDENTITY.tokenIdentifier, FOREIGN_IDENTITY.tokenIdentifier]) {
      const user = (await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', tokenIdentifier)).unique())!
      await ctx.db.patch(user._id, { learnAdaptiveExperienceEntitlement: { enabled: true, updatedAt: Date.now() } })
    }
  })

  const ownerFolderId = await owner.mutation(api.folders.createFolder, { name: 'Physics 101' })
  const sourceDocId = await owner.mutation(api.documents.createDocumentFromText, {
    folderId: ownerFolderId,
    filename: 'thermodynamics.md',
    text: 'In closed systems, entropy increases for spontaneous irreversible processes.',
  })
  const foreignFolderId = await foreign.mutation(api.folders.createFolder, { name: 'Private Foreign Folder' })

  const ownedVoid = (await owner.mutation(api.learnV2Lifecycle.createLearningVoid, {
    folderId: ownerFolderId,
    title: 'Owned Thermodynamics Plan',
    idempotencyKey: 'seed-1',
  }))!
  const ownedBlueprint = (await owner.mutation(api.learnV2Lifecycle.createBlueprintDraft, {
    learningVoidId: ownedVoid._id,
    expectedVoidRevision: 1,
    idempotencyKey: 'seed-2',
  }))!

  const foreignVoid = (await foreign.mutation(api.learnV2Lifecycle.createLearningVoid, {
    folderId: foreignFolderId,
    title: FOREIGN_SECRET_TITLE,
    idempotencyKey: 'seed-3',
  }))!

  const deletedVoid = (await owner.mutation(api.learnV2Lifecycle.createLearningVoid, {
    folderId: ownerFolderId,
    title: 'Deleted Temp Void',
    idempotencyKey: 'seed-4',
  }))!

  const now = Date.now()
  let ownedSessionId!: Id<'studySessions'>
  let foreignSessionId!: Id<'studySessions'>
  let missingSessionId!: Id<'studySessions'>
  let ownedThreadId!: Id<'learningThreads'>
  let foreignThreadId!: Id<'learningThreads'>
  let missingThreadId!: Id<'learningThreads'>
  let v1CourseId!: Id<'courses'>

  await t.run(async (ctx) => {
    await ctx.db.delete(deletedVoid._id)

    v1CourseId = await ctx.db.insert('courses', {
      userId: OWNER_IDENTITY.tokenIdentifier,
      folderId: ownerFolderId,
      title: 'Legacy V1 Physics Course',
      status: 'ready',
      sourceType: 'folder',
      sourceConfidence: { docCount: 1, webPercent: 0 },
      pace: 'steady',
      outlineSections: [],
      completedSectionCount: 0,
      totalSectionCount: 1,
      webSearchEnabled: false,
      createdAt: now,
      updatedAt: now,
    })

    // Seed an accepted blueprint, objective, study plan, and ready session for owner
    await ctx.db.patch(ownedVoid._id, { status: 'active', activeBlueprintRevisionId: ownedBlueprint._id })
    await ctx.db.patch(ownedBlueprint._id, { status: 'accepted', recordRevision: 2 })
    const milestoneId = await ctx.db.insert('learnMilestones', {
      userId: OWNER_IDENTITY.tokenIdentifier,
      blueprintRevisionId: ownedBlueprint._id,
      stableKey: 'milestone-1',
      order: 0,
      title: 'Energy laws',
    })
    await ctx.db.patch(sourceDocId, {
      status: 'success',
      contentHash: 'sha256:deep-link-recovery-thermo',
      sourceRevision: 'source.r1',
    })
    const sourceIdentityId = await ctx.db.insert('learnSourceIdentities', {
      userId: OWNER_IDENTITY.tokenIdentifier,
      learningVoidId: ownedVoid._id,
      origin: 'folder_document',
      externalKey: String(sourceDocId),
      folderDocumentId: sourceDocId,
      title: 'Thermodynamics notes',
    })
    const sourceSnapshotId = await ctx.db.insert('learnSourceSnapshots', {
      userId: OWNER_IDENTITY.tokenIdentifier,
      sourceIdentityId,
      learningVoidId: ownedVoid._id,
      blueprintRevisionId: ownedBlueprint._id,
      revision: 1,
      recordRevision: 1,
      status: 'user_accepted',
      effectiveStatus: 'user_accepted',
      rightsStatus: 'permitted',
      conflictStatus: 'clear',
      contentHash: 'sha256:deep-link-recovery-thermo',
      sourceRevision: 'source.r1',
      createdAt: now,
    })
    const sourceExcerptId = await ctx.db.insert('learnSourceExcerpts', {
      userId: OWNER_IDENTITY.tokenIdentifier,
      sourceSnapshotId,
      locator: 'page:1',
      excerpt: 'In closed systems, entropy increases for spontaneous irreversible processes.',
      rightsStatus: 'permitted',
    })
    const objectiveId = await ctx.db.insert('learnObjectives', {
      userId: OWNER_IDENTITY.tokenIdentifier,
      blueprintRevisionId: ownedBlueprint._id,
      stableKey: 'objective-1',
      milestoneId,
      order: 0,
      title: 'Explain entropy',
      capability: 'Explain why entropy increases in closed systems',
      estimatedMinutes: 20,
      coverage: 'strong',
      assessmentContract: assessment,
    })
    await ctx.db.insert('learnObjectiveSources', {
      userId: OWNER_IDENTITY.tokenIdentifier,
      objectiveId,
      sourceSnapshotId,
      coverage: 'strong',
    })
    const planId = await ctx.db.insert('studyPlans', {
      userId: OWNER_IDENTITY.tokenIdentifier,
      learningVoidId: ownedVoid._id,
      revision: 1,
      createdAt: now,
    })
    const planRevisionId = await ctx.db.insert('studyPlanRevisions', {
      userId: OWNER_IDENTITY.tokenIdentifier,
      studyPlanId: planId,
      learningVoidId: ownedVoid._id,
      blueprintRevisionId: ownedBlueprint._id,
      blueprintRecordRevision: 2,
      revision: 1,
      recordRevision: 1,
      status: 'accepted',
      timezone: 'UTC',
      feasibility: 'feasible',
      inputSnapshot: '{}',
      resultSnapshot: '{"status":"feasible"}',
      createdAt: now,
      updatedAt: now,
    })
    await ctx.db.patch(planId, { activeRevisionId: planRevisionId })
    ownedSessionId = await ctx.db.insert('studySessions', {
      userId: OWNER_IDENTITY.tokenIdentifier,
      studyPlanRevisionId: planRevisionId,
      primaryObjectiveId: objectiveId,
      placementKind: 'learning',
      status: 'ready',
      revision: 1,
      scheduledStartAt: now - 60_000,
      scheduledEndAt: now + 1_200_000,
      timezone: 'UTC',
    })
    const ownedContentId = await ctx.db.insert('sessionContent', {
      userId: OWNER_IDENTITY.tokenIdentifier,
      studySessionId: ownedSessionId,
      studyPlanRevisionId: planRevisionId,
      blueprintRevisionId: ownedBlueprint._id,
      objectiveId,
      revision: 1,
      status: 'published',
      publicSourceAuditStatus: 'folder_only',
      createdAt: now,
      publishedAt: now,
    })
    await ctx.db.insert('sessionContentBlocks', {
      userId: OWNER_IDENTITY.tokenIdentifier,
      sessionContentId: ownedContentId,
      kind: 'retrieval',
      order: 0,
      content: 'Recall why entropy increases in closed systems.',
    })
    const claimId = await ctx.db.insert('sessionContentClaims', {
      userId: OWNER_IDENTITY.tokenIdentifier,
      sessionContentId: ownedContentId,
      order: 0,
      claim: 'Entropy increases for spontaneous irreversible processes in closed systems.',
    })
    await ctx.db.insert('learnClaimSupports', {
      userId: OWNER_IDENTITY.tokenIdentifier,
      sessionContentClaimId: claimId,
      sourceExcerptId,
      sourceSnapshotId,
      entailment: 'entailed',
      verifierVersion: 'fixture-verifier.v1',
      confidence: 0.95,
      conflictStatus: 'clear',
      evidenceStatus: 'evidence_available',
    })

    const deletedSessionId = await ctx.db.insert('studySessions', {
      userId: OWNER_IDENTITY.tokenIdentifier,
      studyPlanRevisionId: planRevisionId,
      primaryObjectiveId: objectiveId,
      placementKind: 'learning',
      status: 'ready',
      revision: 1,
      scheduledStartAt: now - 60_000,
      scheduledEndAt: now + 1_200_000,
      timezone: 'UTC',
    })
    await ctx.db.delete(deletedSessionId)
    missingSessionId = deletedSessionId

    const foreignPlanId = await ctx.db.insert('studyPlans', {
      userId: FOREIGN_IDENTITY.tokenIdentifier,
      learningVoidId: foreignVoid._id,
      revision: 1,
      createdAt: now,
    })
    const foreignPlanRevisionId = await ctx.db.insert('studyPlanRevisions', {
      userId: FOREIGN_IDENTITY.tokenIdentifier,
      studyPlanId: foreignPlanId,
      learningVoidId: foreignVoid._id,
      revision: 1,
      recordRevision: 1,
      status: 'accepted',
      timezone: 'UTC',
      feasibility: 'feasible',
      inputSnapshot: '{}',
      resultSnapshot: '{"status":"feasible"}',
      createdAt: now,
      updatedAt: now,
    })
    await ctx.db.patch(foreignPlanId, { activeRevisionId: foreignPlanRevisionId })
    foreignSessionId = await ctx.db.insert('studySessions', {
      userId: FOREIGN_IDENTITY.tokenIdentifier,
      studyPlanRevisionId: foreignPlanRevisionId,
      primaryObjectiveId: objectiveId,
      placementKind: 'learning',
      status: 'ready',
      revision: 1,
      scheduledStartAt: now - 60_000,
      scheduledEndAt: now + 1_200_000,
      timezone: 'UTC',
    })

    // Seed owned, deleted, and foreign adaptive learning threads
    ownedThreadId = await ctx.db.insert('learningThreads', {
      userId: OWNER_IDENTITY.tokenIdentifier,
      authorityKind: 'standalone',
      lifecycle: 'active',
      intent: 'understand',
      availableTime: '15',
      sourceScope: { kind: 'none' },
      originalNeed: 'Explain entropy intuitively',
      outcome: 'Explain entropy clearly',
      evidenceState: 'none',
      revision: 1,
      createdAt: now,
      updatedAt: now,
    })
    foreignThreadId = await ctx.db.insert('learningThreads', {
      userId: FOREIGN_IDENTITY.tokenIdentifier,
      authorityKind: 'standalone',
      lifecycle: 'active',
      intent: 'understand',
      availableTime: '15',
      sourceScope: { kind: 'none' },
      originalNeed: FOREIGN_SECRET_OUTCOME,
      outcome: FOREIGN_SECRET_OUTCOME,
      evidenceState: 'none',
      revision: 1,
      createdAt: now,
      updatedAt: now,
    })
    const tempThreadId = await ctx.db.insert('learningThreads', {
      userId: OWNER_IDENTITY.tokenIdentifier,
      authorityKind: 'standalone',
      lifecycle: 'active',
      intent: 'understand',
      availableTime: '15',
      sourceScope: { kind: 'none' },
      originalNeed: 'Deleted thread',
      outcome: 'Deleted thread',
      evidenceState: 'none',
      revision: 1,
      createdAt: now,
      updatedAt: now,
    })
    await ctx.db.delete(tempThreadId)
    missingThreadId = tempThreadId
  })

  return {
    owner: owner as unknown as ServerRunner,
    ownedVoidId: ownedVoid._id,
    ownedSessionId,
    ownedThreadId,
    missingVoidId: deletedVoid._id,
    missingSessionId,
    missingThreadId,
    foreignVoidId: foreignVoid._id,
    foreignSessionId,
    foreignThreadId,
    v1CourseId,
  }
}

const pagePath = (...parts: string[]) => ['~', 'pages', 'app', 'learn', ...parts].join('/')

let fixture!: SeededFixture

beforeAll(async () => {
  vi.stubEnv('LEARN_V2_ENABLED', 'true')
  await Promise.all([
    import(pagePath('[learningVoidId]', 'index.vue')),
    import(pagePath('[learningVoidId]', 'calibration.vue')),
    import(pagePath('[learningVoidId]', 'sessions', '[sessionId].vue')),
    import(pagePath('void', '[threadId].vue')),
    import(pagePath('thread', '[threadId].vue')),
  ])
  fixture = await seedFixture()
}, 60_000)

afterAll(() => {
  vi.unstubAllEnvs()
})

beforeEach(() => {
  v2Allowed.value = true
  adaptiveAllowed.value = true
  isOnline.value = true
  activeServer = fixture.owner
  recordedQueries.length = 0
  recordedQueryErrors.length = 0
  transientFailureFor = null
  redactServerErrorsLikeProduction = false
  routeState.params = { learningVoidId: '', sessionId: '', threadId: '' }
  routeState.query = {}
  routeState.hash = ''
})

afterEach(() => {
  transientFailureFor = null
  redactServerErrorsLikeProduction = false
})

function assertNoCrossTableProbesFromV2() {
  const names = recordedQueries.map(entry => entry.name)
  expect(names.some(name => name.startsWith('courses:'))).toBe(false)
  expect(names.some(name => name.startsWith('learnAdaptive'))).toBe(false)
}

function assertUnavailableRecovery(text: string, href: string | undefined) {
  expect(text).toContain('This study link isn’t available')
  expect(text).toContain('This link can’t be opened from your account. Head back to Learn to open your study spaces.')
  expect(text).toContain('Your study spaces in Learn aren’t affected.')
  expect(href).toBe('/app/learn')
  expect(text).not.toContain(FOREIGN_SECRET_TITLE)
  expect(text).not.toContain(FOREIGN_SECRET_OUTCOME)
  expect(text).not.toContain('Loading learning workspace')
  expect(text).not.toContain('Preparing calibration')
  expect(text).not.toContain('Preparing your focused session')
  expect(text).not.toContain('Loading your Void')
  expect(text).not.toContain('Try again')
}

describe('B7 failed Learn deep-link recovery across V2 and adaptive routes', () => {
  describe('V2 workspace route (/app/learn/:learningVoidId)', () => {
    it('renders the valid owned workspace control normally', async () => {
      routeState.params.learningVoidId = fixture.ownedVoidId
      const Page = await import(pagePath('[learningVoidId]', 'index.vue'))
      const wrapper = await mountWithRealConvexClient(Page.default, `/app/learn/${fixture.ownedVoidId}`)
      await vi.waitFor(() => expect(wrapper.text()).toContain('Owned Thermodynamics Plan'))
      expect(wrapper.find('[data-testid="learn-v2-workspace-unavailable"]').exists()).toBe(false)
      assertNoCrossTableProbesFromV2()
      wrapper.unmount()
    })

    it.each([
      ['missing ID', () => fixture.missingVoidId],
      ['foreign ID', () => fixture.foreignVoidId],
      ['invalid string ID', () => 'not-a-valid-convex-id'],
      ['V1 course ID (wrong table)', () => fixture.v1CourseId],
      ['adaptive thread ID (wrong table)', () => fixture.ownedThreadId],
    ])('resolves %s to identical non-disclosing unavailable recovery without probing other tables', async (_label, getId) => {
      const targetId = getId()
      routeState.params.learningVoidId = targetId
      const Page = await import(pagePath('[learningVoidId]', 'index.vue'))
      const wrapper = await mountWithRealConvexClient(Page.default, `/app/learn/${targetId}`)

      await vi.waitFor(() => expect(wrapper.find('[data-testid="learn-v2-workspace-unavailable"]').exists()).toBe(true))
      const recovery = wrapper.get('[data-testid="learn-v2-workspace-unavailable"]')
      assertUnavailableRecovery(recovery.text(), recovery.get('a').attributes('href'))
      expect(wrapper.find('[data-testid="learn-v2-workspace-read-error"]').exists()).toBe(false)
      assertNoCrossTableProbesFromV2()
      wrapper.unmount()
    })

    it('short-circuits whitespace-only learningVoidId without issuing a mission subscription', async () => {
      routeState.params.learningVoidId = '   '
      const Page = await import(pagePath('[learningVoidId]', 'index.vue'))
      const wrapper = await mountWithRealConvexClient(Page.default, '/app/learn/%20%20%20')

      await vi.waitFor(() => expect(wrapper.find('[data-testid="learn-v2-workspace-unavailable"]').exists()).toBe(true))
      const recovery = wrapper.get('[data-testid="learn-v2-workspace-unavailable"]')
      assertUnavailableRecovery(recovery.text(), recovery.get('a').attributes('href'))
      expect(recordedQueries.some(entry => entry.name === 'learnV2Journey:getMission')).toBe(false)
      assertNoCrossTableProbesFromV2()
      wrapper.unmount()
    })

    it('keeps identical terminal unavailable recovery under Convex production error redaction for V1 course and malformed IDs', async () => {
      redactServerErrorsLikeProduction = true
      for (const badId of [fixture.v1CourseId, 'malformed-prod-id']) {
        recordedQueryErrors.length = 0
        routeState.params.learningVoidId = badId
        const Page = await import(pagePath('[learningVoidId]', 'index.vue'))
        const wrapper = await mountWithRealConvexClient(Page.default, `/app/learn/${badId}`)

        await vi.waitFor(() => expect(wrapper.find('[data-testid="learn-v2-workspace-unavailable"]').exists()).toBe(true))
        const recovery = wrapper.get('[data-testid="learn-v2-workspace-unavailable"]')
        assertUnavailableRecovery(recovery.text(), recovery.get('a').attributes('href'))
        expect(wrapper.find('[data-testid="learn-v2-workspace-read-error"]').exists()).toBe(false)
        expect(recordedQueryErrors).toEqual([])
        assertNoCrossTableProbesFromV2()
        wrapper.unmount()
      }
    })

    it('shows transient error with retry and recovers to the valid workspace on a production-redacted server error', async () => {
      let failOnce = true
      transientFailureFor = (name) => {
        if (name === 'learnV2Journey:getMission' && failOnce) {
          failOnce = false
          return new Error('[CONVEX Q(learnV2Journey:getMission)] [Request ID: req_prod_500] Server Error\nCalled by client')
        }
        return null
      }
      routeState.params.learningVoidId = fixture.ownedVoidId
      const Page = await import(pagePath('[learningVoidId]', 'index.vue'))
      const wrapper = await mountWithRealConvexClient(Page.default, `/app/learn/${fixture.ownedVoidId}`)

      await vi.waitFor(() => expect(wrapper.find('[data-testid="learn-v2-workspace-read-error"]').exists()).toBe(true))
      const errorBox = wrapper.get('[data-testid="learn-v2-workspace-read-error"]')
      expect(errorBox.text()).toContain('Couldn’t load this study link')
      expect(errorBox.get('a').attributes('href')).toBe('/app/learn')

      await wrapper.get('[data-testid="learn-v2-workspace-read-retry"]').trigger('click')
      await vi.waitFor(() => expect(wrapper.text()).toContain('Owned Thermodynamics Plan'))
      expect(wrapper.find('[data-testid="learn-v2-workspace-read-error"]').exists()).toBe(false)
      assertNoCrossTableProbesFromV2()
      wrapper.unmount()
    })
  })

  describe('V2 calibration route (/app/learn/:learningVoidId/calibration)', () => {
    it('renders the valid owned calibration control normally', async () => {
      routeState.params.learningVoidId = fixture.ownedVoidId
      const Page = await import(pagePath('[learningVoidId]', 'calibration.vue'))
      const wrapper = await mountWithRealConvexClient(Page.default, `/app/learn/${fixture.ownedVoidId}/calibration`)
      await vi.waitFor(() => expect(wrapper.text()).toContain('Find your starting point'))
      expect(wrapper.text()).toContain('Explain why entropy increases in closed systems')
      expect(wrapper.find('[data-testid="learn-v2-calibration-unavailable"]').exists()).toBe(false)
      assertNoCrossTableProbesFromV2()
      wrapper.unmount()
    })

    it.each([
      ['missing ID', () => fixture.missingVoidId],
      ['foreign ID', () => fixture.foreignVoidId],
      ['invalid string ID', () => 'invalid-calibration-id'],
      ['V1 course ID (wrong table)', () => fixture.v1CourseId],
    ])('resolves %s to terminal unavailable without broken workspace link', async (_label, getId) => {
      const targetId = getId()
      routeState.params.learningVoidId = targetId
      const Page = await import(pagePath('[learningVoidId]', 'calibration.vue'))
      const wrapper = await mountWithRealConvexClient(Page.default, `/app/learn/${targetId}/calibration`)

      await vi.waitFor(() => expect(wrapper.find('[data-testid="learn-v2-calibration-unavailable"]').exists()).toBe(true))
      const recovery = wrapper.get('[data-testid="learn-v2-calibration-unavailable"]')
      assertUnavailableRecovery(recovery.text(), recovery.get('a').attributes('href'))
      // Only authorized recovery link (/app/learn) — no broken back-to-workspace link
      expect(wrapper.findAll('a').map(link => link.attributes('href'))).toEqual(['/app/learn'])
      assertNoCrossTableProbesFromV2()
      wrapper.unmount()
    })

    it('offers transient retry and recovers on calibration read failure', async () => {
      let failOnce = true
      transientFailureFor = (name) => {
        if (name === 'learnV2Journey:getMission' && failOnce) {
          failOnce = false
          return new Error('Temporary socket error')
        }
        return null
      }
      routeState.params.learningVoidId = fixture.ownedVoidId
      const Page = await import(pagePath('[learningVoidId]', 'calibration.vue'))
      const wrapper = await mountWithRealConvexClient(Page.default, `/app/learn/${fixture.ownedVoidId}/calibration`)

      await vi.waitFor(() => expect(wrapper.find('[data-testid="learn-v2-calibration-read-error"]').exists()).toBe(true))
      expect(wrapper.findAll('a').map(link => link.attributes('href'))).toEqual(['/app/learn'])
      await wrapper.get('[data-testid="learn-v2-calibration-read-retry"]').trigger('click')
      await vi.waitFor(() => expect(wrapper.text()).toContain('Find your starting point'))
      assertNoCrossTableProbesFromV2()
      wrapper.unmount()
    })
  })

  describe('V2 session route (/app/learn/:learningVoidId/sessions/:sessionId)', () => {
    const sessionStub = {
      LearnV2TodaySession: {
        props: ['candidate'],
        template: '<div data-testid="valid-session-control">{{ candidate.objectiveTitle }}</div>',
      },
    }

    it('renders the valid owned session control normally', async () => {
      routeState.params.learningVoidId = fixture.ownedVoidId
      routeState.params.sessionId = fixture.ownedSessionId
      const Page = await import(pagePath('[learningVoidId]', 'sessions', '[sessionId].vue'))
      const wrapper = await mountWithRealConvexClient(
        Page.default,
        `/app/learn/${fixture.ownedVoidId}/sessions/${fixture.ownedSessionId}`,
        sessionStub,
      )
      await vi.waitFor(() => expect(wrapper.find('[data-testid="valid-session-control"]').exists()).toBe(true))
      expect(wrapper.get('[data-testid="valid-session-control"]').text()).toContain('Explain entropy')
      assertNoCrossTableProbesFromV2()
      wrapper.unmount()
    })

    it.each([
      ['missing session ID', () => [fixture.ownedVoidId, fixture.missingSessionId] as const],
      ['foreign void and session IDs', () => [fixture.foreignVoidId, fixture.foreignSessionId] as const],
      ['invalid session string', () => [fixture.ownedVoidId, 'not-a-session-id'] as const],
      ['V1 course ID as void + session', () => [fixture.v1CourseId, fixture.v1CourseId] as const],
      ['learningVoidId passed as sessionId (wrong table)', () => [fixture.ownedVoidId, fixture.ownedVoidId] as const],
    ])('resolves %s to terminal unavailable without probing other tables', async (_label, getPair) => {
      const [voidId, sessionId] = getPair()
      routeState.params.learningVoidId = voidId
      routeState.params.sessionId = sessionId
      const Page = await import(pagePath('[learningVoidId]', 'sessions', '[sessionId].vue'))
      const wrapper = await mountWithRealConvexClient(
        Page.default,
        `/app/learn/${voidId}/sessions/${sessionId}`,
        sessionStub,
      )

      await vi.waitFor(() => expect(wrapper.find('[data-testid="learn-v2-session-unavailable"]').exists()).toBe(true))
      const recovery = wrapper.get('[data-testid="learn-v2-session-unavailable"]')
      assertUnavailableRecovery(recovery.text(), recovery.get('a').attributes('href'))
      expect(wrapper.find('[data-testid="learn-v2-session-read-error"]').exists()).toBe(false)
      expect(recordedQueryErrors).toEqual([])
      assertNoCrossTableProbesFromV2()
      wrapper.unmount()
    })

    it('offers transient retry and recovers to the valid session', async () => {
      let failOnce = true
      transientFailureFor = (name) => {
        if (name === 'learnV2Journey:getSessionCandidate' && failOnce) {
          failOnce = false
          return new Error('Temporary backend error')
        }
        return null
      }
      routeState.params.learningVoidId = fixture.ownedVoidId
      routeState.params.sessionId = fixture.ownedSessionId
      const Page = await import(pagePath('[learningVoidId]', 'sessions', '[sessionId].vue'))
      const wrapper = await mountWithRealConvexClient(
        Page.default,
        `/app/learn/${fixture.ownedVoidId}/sessions/${fixture.ownedSessionId}`,
        sessionStub,
      )

      await vi.waitFor(() => expect(wrapper.find('[data-testid="learn-v2-session-read-error"]').exists()).toBe(true))
      expect(wrapper.get('[data-testid="learn-v2-session-read-error"]').text()).toContain('Couldn’t load this study link')
      await wrapper.get('[data-testid="learn-v2-session-read-retry"]').trigger('click')
      await vi.waitFor(() => expect(wrapper.find('[data-testid="valid-session-control"]').exists()).toBe(true))
      assertNoCrossTableProbesFromV2()
      wrapper.unmount()
    })
  })

  describe('Adaptive Void route (/app/learn/void/:threadId) and legacy redirect (/app/learn/thread/:threadId)', () => {
    it('redirects legacy /app/learn/thread/:threadId to canonical /app/learn/void/:threadId', async () => {
      routeState.params.threadId = fixture.ownedThreadId
      const Page = await import(pagePath('void', '[threadId].vue'))
      const wrapper = await mountWithRealConvexClient(Page.default, `/app/learn/void/${fixture.ownedThreadId}`)
      const resolved = wrapper.vm.$router.resolve(`/app/learn/thread/${fixture.v1CourseId}`)
      expect(resolved.name).toBe('app-learn-thread-threadId')
      expect(resolved.matched.at(-1)?.redirect).toEqual({ name: 'app-learn-void-threadId' })
      wrapper.unmount()
    })

    it('renders the valid owned adaptive Void control normally', async () => {
      routeState.params.threadId = fixture.ownedThreadId
      const Page = await import(pagePath('void', '[threadId].vue'))
      const wrapper = await mountWithRealConvexClient(Page.default, `/app/learn/void/${fixture.ownedThreadId}`)
      await vi.waitFor(() => expect(wrapper.find('[data-testid="learn-adaptive-thread-shell"]').exists()).toBe(true))
      expect(wrapper.text()).toContain('Explain entropy clearly')
      wrapper.unmount()
    })

    it.each([
      ['missing thread ID', () => fixture.missingThreadId],
      ['foreign thread ID', () => fixture.foreignThreadId],
      ['invalid string ID', () => 'malformed-thread-id'],
      ['V1 course ID (wrong table)', () => fixture.v1CourseId],
      ['V2 learningVoid ID (wrong table)', () => fixture.ownedVoidId],
    ])('resolves %s to identical non-disclosing unavailable recovery', async (_label, getId) => {
      const targetId = getId()
      redactServerErrorsLikeProduction = true
      routeState.params.threadId = targetId
      const Page = await import(pagePath('void', '[threadId].vue'))
      const wrapper = await mountWithRealConvexClient(Page.default, `/app/learn/void/${targetId}`)

      await vi.waitFor(() => expect(wrapper.find('[data-testid="learn-adaptive-thread-unavailable"]').exists()).toBe(true))
      const recovery = wrapper.get('[data-testid="learn-adaptive-thread-unavailable"]')
      assertUnavailableRecovery(recovery.text(), recovery.get('[data-testid="learn-adaptive-safe-destination"]').attributes('href'))
      expect(wrapper.find('[data-testid="learn-adaptive-thread-error"]').exists()).toBe(false)
      expect(recordedQueryErrors).toEqual([])
      const queryNames = recordedQueries.map(entry => entry.name)
      expect(queryNames.some(name => name.startsWith('courses:'))).toBe(false)
      expect(queryNames.some(name => name.startsWith('learnV2Journey:'))).toBe(false)
      // Sibling threadId-parameterized queries stay suppressed until an owned thread resolves
      for (const siblingQuery of [
        'learnAdaptiveCanvas:getCanvas',
        'learnAdaptiveRecovery:getDiagnosticCanvas',
        'learnAdaptive:getArtifactCanvas',
        'learnAdaptive:getReflectionCanvas',
        'learnAdaptive:getMemory',
        'learnAdaptive:listThreadContributions',
        'learnAdaptiveEvidence:getThreadActivityEvidence',
      ]) {
        expect(queryNames).not.toContain(siblingQuery)
      }
      wrapper.unmount()
    })

    it('offers transient retry on a production-redacted adaptive Void read error and recovers to the owned Void', async () => {
      let failOnce = true
      transientFailureFor = (name) => {
        if (name === 'learnAdaptive:getThread' && failOnce) {
          failOnce = false
          return new Error('[CONVEX Q(learnAdaptive:getThread)] [Request ID: req_prod_503] Server Error\nCalled by client')
        }
        return null
      }
      routeState.params.threadId = fixture.ownedThreadId
      const Page = await import(pagePath('void', '[threadId].vue'))
      const wrapper = await mountWithRealConvexClient(Page.default, `/app/learn/void/${fixture.ownedThreadId}`)

      await vi.waitFor(() => expect(wrapper.find('[data-testid="learn-adaptive-thread-error"]').exists()).toBe(true))
      expect(wrapper.get('[data-testid="learn-adaptive-thread-error"]').text()).toContain('Couldn’t load this study link')
      expect(wrapper.get('[data-testid="learn-adaptive-safe-destination"]').attributes('href')).toBe('/app/learn')

      await wrapper.get('[data-testid="learn-adaptive-thread-retry"]').trigger('click')
      await vi.waitFor(() => expect(wrapper.find('[data-testid="learn-adaptive-thread-shell"]').exists()).toBe(true))
      expect(wrapper.text()).toContain('Explain entropy clearly')
      wrapper.unmount()
    })
  })

  describe('signed-out arrival behavior (#377 / #653)', () => {
    it('preserves signed-out redirect to /login for Learn deep links', async () => {
      const router = useRouter()
      const record = router.resolve('/app/learn/void/missing-id').matched.at(-1)!
      const previousAuth = record.meta.auth
      record.meta.auth = false
      const loggedIn = ref(false)
      const ready = ref(false)
      const previousPath = router.currentRoute.value.fullPath
      await router.push('/app/learn/void/missing-id')

      const replaceSpy = vi.spyOn(router, 'replace').mockResolvedValue(undefined)
      const stop = installSignedOutRedirect(router, loggedIn, ready)
      try {
        ready.value = true
        await nextTick()
        expect(replaceSpy).toHaveBeenCalledWith({
          path: '/login',
          replace: true,
          query: { redirect: '/app/learn/void/missing-id' },
        })
      }
      finally {
        stop()
        replaceSpy.mockRestore()
        record.meta.auth = previousAuth
        await router.replace(previousPath || '/login')
      }
    })
  })
})
