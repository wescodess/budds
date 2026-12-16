// @vitest-environment node
import type { H3Event } from 'h3'
import { convexTest } from 'convex-test'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { api, internal } from '../../../../../convex/_generated/api'
import schema from '../../../../../convex/schema'
import { seedMeasurementStorage } from '../../../../../tests/fixtures/learn-v2-measurement-storage'
import {
  LEARN_V2_ASSESSMENT_V2_VERSION,
  LEARN_V2_MASTERY_LADDER_THRESHOLD_VERSION,
  LEARN_V2_MASTERY_LADDER_TRANSITION_VERSION,
} from '../../../../../shared/learn-phase-e-capabilities'
import {
  COMPETENCE_LINK_ISSUER,
  COMPETENCE_LINK_SCHEMA_VERSION,
  COMPETENCE_LINK_VERIFY_PATH,
  LEARN_M5_CAPSTONE_CONTRACT_VERSION,
  PUBLIC_COMPETENCE_VERIFICATION_ALLOWED_KEYS,
  buildCompetenceVerificationUrl,
  type PublicCompetenceVerificationProjection,
} from '../../../../../shared/learn-m5-capstones'

const phaseGFlags = vi.hoisted(() => ({ enabled: false }))

vi.mock('../../../../../shared/learn-phase-g-capabilities', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../../shared/learn-phase-g-capabilities')>()
  return {
    ...actual,
    get HAS_PHASE_G_CAPABILITIES() { return phaseGFlags.enabled },
    get LEARN_PHASE_G_CAPABILITIES() {
      return Object.freeze({ ...actual.LEARN_PHASE_G_CAPABILITIES, sharedPublicSourceCache: phaseGFlags.enabled })
    },
  }
})

const m5Flags = vi.hoisted(() => ({
  appliedCapstones: false,
  verifiableCompetenceLinks: false,
}))

const convexMock = vi.hoisted(() => ({
  urls: [] as string[],
  setAuthCalls: 0,
  queryFn: vi.fn(),
}))

vi.mock('../../../../../shared/learn-m5-capstones', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../../shared/learn-m5-capstones')>()
  return {
    ...actual,
    get HAS_M5_CAPSTONE_CAPABILITIES() { return m5Flags.appliedCapstones || m5Flags.verifiableCompetenceLinks },
    get LEARN_M5_CAPSTONE_CAPABILITIES() {
      return Object.freeze({
        appliedCapstones: m5Flags.appliedCapstones,
        bridgeLocalVerification: false,
        verifiableCompetenceLinks: m5Flags.verifiableCompetenceLinks,
      })
    },
    isAppliedCapstonesEnabled: () => m5Flags.appliedCapstones,
    isVerifiableCompetenceLinksEnabled: () => m5Flags.appliedCapstones && m5Flags.verifiableCompetenceLinks,
  }
})

vi.mock('convex/browser', () => ({
  ConvexHttpClient: class MockConvexHttpClient {
    constructor(url: string) { convexMock.urls.push(url) }
    setAuth() { convexMock.setAuthCalls += 1 }
    query(ref: unknown, args: unknown) { return convexMock.queryFn(ref, args) }
  },
}))

const BASE_NOW_MS = 1_765_800_000_000
const VALID_REF = 'cred_9k7x2m4q8p1w6n3v8t5y1234'
const VALID_DIGEST = 'a'.repeat(64)

function createMockEvent(options: {
  readonly path?: string
  readonly headers?: Record<string, string>
  readonly runtimeConvexUrl?: string
} = {}) {
  const responseHeaders = new Map<string, string>()
  let statusCode = 200
  const reqHeaders = Object.fromEntries(Object.entries(options.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]))
  const event = {
    path: options.path ?? `/api/learn/v2/competence/verify?ref=${VALID_REF}`,
    context: {},
    node: { req: { socket: { remoteAddress: '203.0.113.10' } } },
  } as unknown as H3Event

  vi.stubGlobal('defineEventHandler', (fn: (e: H3Event) => unknown) => fn)
  vi.stubGlobal('createError', (details: { statusCode: number, message: string }) => Object.assign(new Error(details.message), details))
  vi.stubGlobal('setResponseHeader', (_e: H3Event, name: string, value: string | number) => { responseHeaders.set(name.toLowerCase(), String(value)) })
  vi.stubGlobal('setResponseStatus', (_e: H3Event, code: number) => { statusCode = code })
  vi.stubGlobal('getRequestHeader', (_e: H3Event, name: string) => reqHeaders[name.toLowerCase()])
  vi.stubGlobal('getRequestURL', (e: H3Event) => new URL(`https://budds.app${e.path ?? '/'}`))
  vi.stubGlobal('useRuntimeConfig', () => ({ public: { convex: { url: options.runtimeConvexUrl ?? '' } } }))

  return {
    event,
    getStatus: () => statusCode,
    getHeaders: () => Object.fromEntries(responseHeaders.entries()),
  }
}

function buildVerifiedProjection(overrides: Record<string, unknown> = {}): PublicCompetenceVerificationProjection {
  return {
    schemaVersion: COMPETENCE_LINK_SCHEMA_VERSION,
    issuer: COMPETENCE_LINK_ISSUER,
    credentialRef: VALID_REF,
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
    evidenceCommitmentDigest: VALID_DIGEST,
    verifiedAt: BASE_NOW_MS,
    ...overrides,
  } as PublicCompetenceVerificationProjection
}

describe('GET /api/learn/v2/competence/verify', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(BASE_NOW_MS)
    m5Flags.appliedCapstones = false
    m5Flags.verifiableCompetenceLinks = false
    convexMock.urls = []
    convexMock.setAuthCalls = 0
    convexMock.queryFn.mockReset()
    vi.unstubAllEnvs()
  })

  afterEach(async () => {
    const mod = await import('./verify.get')
    mod.resetCompetenceVerifyRateLimitForTests()
    vi.useRealTimers()
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  test('short-circuits with 404, strict no-store headers, and 0 Convex calls while default-off', async () => {
    const ctx = createMockEvent()
    const handler = (await import('./verify.get')).default
    await expect(handler(ctx.event)).rejects.toMatchObject({ statusCode: 404, message: 'Not found' })
    expect(ctx.getHeaders()).toEqual({
      'cache-control': 'no-store',
      'pragma': 'no-cache',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      'x-frame-options': 'DENY',
    })
    expect(convexMock.urls).toHaveLength(0)
    expect(convexMock.queryFn).not.toHaveBeenCalled()
  })

  test('returns 200 with strict PUBLIC_COMPETENCE_VERIFICATION_ALLOWED_KEYS, no-store headers, and unauthenticated Convex query via CI-env NUXT_PUBLIC_CONVEX_URL', async () => {
    m5Flags.appliedCapstones = true
    m5Flags.verifiableCompetenceLinks = true
    vi.stubEnv('NUXT_PUBLIC_CONVEX_URL', 'https://ci-parity.convex.cloud')
    convexMock.queryFn.mockResolvedValue(buildVerifiedProjection())

    const ctx = createMockEvent({ headers: { 'cf-connecting-ip': '198.51.100.24' } })
    const handler = (await import('./verify.get')).default
    const body = await handler(ctx.event) as Record<string, unknown>

    expect(ctx.getStatus()).toBe(200)
    expect(ctx.getHeaders()['cache-control']).toBe('no-store')
    expect(ctx.getHeaders()['referrer-policy']).toBe('no-referrer')
    expect(convexMock.urls).toEqual(['https://ci-parity.convex.cloud'])
    expect(convexMock.setAuthCalls).toBe(0)
    expect(Object.keys(body).every(key => (PUBLIC_COMPETENCE_VERIFICATION_ALLOWED_KEYS as readonly string[]).includes(key))).toBe(true)
    expect(body).toMatchObject({
      verified: true,
      status: 'verified',
      credentialRef: VALID_REF,
      keyId: 'budds-ed25519-2026-q4-v1',
      policyVersion: LEARN_M5_CAPSTONE_CONTRACT_VERSION,
    })
  })

  test('collapses missing, malformed, duplicate, prototype, revoked, withdrawn, expired, deleted, and PII-leaking responses into ONE identical generic 404 unavailable envelope', async () => {
    m5Flags.appliedCapstones = true
    m5Flags.verifiableCompetenceLinks = true
    vi.stubEnv('NUXT_PUBLIC_CONVEX_URL', 'https://ci-parity.convex.cloud')
    const handler = (await import('./verify.get')).default

    const expectedGeneric = {
      schemaVersion: COMPETENCE_LINK_SCHEMA_VERSION,
      issuer: COMPETENCE_LINK_ISSUER,
      credentialRef: null,
      status: 'unavailable',
      verified: false,
      reason: 'withdrawal_authority_unavailable',
      reissuanceRequired: false,
      verifiedAt: BASE_NOW_MS,
    }

    // Input-level failures (0 Convex calls)
    for (const badPath of [
      '/api/learn/v2/competence/verify',
      '/api/learn/v2/competence/verify?ref=not-valid',
      `/api/learn/v2/competence/verify?ref=${VALID_REF}&ref=${VALID_REF}`,
      `/api/learn/v2/competence/verify?ref=${VALID_REF}&__proto__=polluted`,
      `/api/learn/v2/competence/verify?ref=${VALID_REF}&extra=1`,
    ]) {
      const ctx = createMockEvent({ path: badPath, headers: { 'cf-connecting-ip': '198.51.100.30' } })
      const body = await handler(ctx.event)
      expect(ctx.getStatus(), badPath).toBe(404)
      expect(ctx.getHeaders()['cache-control'], badPath).toBe('no-store')
      expect(body, badPath).toEqual(expectedGeneric)
    }
    expect(convexMock.queryFn).not.toHaveBeenCalled()

    // Server-side failure states & anti-enumeration + allowlist defense-in-depth
    const nonVerifiedPayloads: unknown[] = [
      null,
      { schemaVersion: COMPETENCE_LINK_SCHEMA_VERSION, issuer: COMPETENCE_LINK_ISSUER, credentialRef: VALID_REF, status: 'revoked', verified: false, reason: 'revoked', reissuanceRequired: true, verifiedAt: BASE_NOW_MS },
      { schemaVersion: COMPETENCE_LINK_SCHEMA_VERSION, issuer: COMPETENCE_LINK_ISSUER, credentialRef: VALID_REF, status: 'revoked', verified: false, reason: 'backing_source_withdrawn', reissuanceRequired: true, verifiedAt: BASE_NOW_MS },
      { schemaVersion: COMPETENCE_LINK_SCHEMA_VERSION, issuer: COMPETENCE_LINK_ISSUER, credentialRef: VALID_REF, status: 'expired', verified: false, reason: 'credential_expired', reissuanceRequired: true, verifiedAt: BASE_NOW_MS },
      { schemaVersion: COMPETENCE_LINK_SCHEMA_VERSION, issuer: COMPETENCE_LINK_ISSUER, credentialRef: null, status: 'unavailable', verified: false, reason: 'owner_deleted', reissuanceRequired: false, verifiedAt: BASE_NOW_MS },
      { ...buildVerifiedProjection(), email: 'leak@example.com' },
      { ...buildVerifiedProjection(), capabilityLabel: 'Rubric answer key leaked here' },
    ]
    for (const [idx, payload] of nonVerifiedPayloads.entries()) {
      convexMock.queryFn.mockResolvedValueOnce(payload)
      const ctx = createMockEvent({ headers: { 'cf-connecting-ip': `198.51.100.${40 + idx}` } })
      const body = await handler(ctx.event)
      expect(ctx.getStatus()).toBe(404)
      expect(ctx.getHeaders()['cache-control']).toBe('no-store')
      expect(body).toEqual(expectedGeneric)
    }
  })

  test('enforces bounded anonymous per-IP rate limiting with 429, Retry-After, no-store, and zero credentialRef echo', async () => {
    m5Flags.appliedCapstones = true
    m5Flags.verifiableCompetenceLinks = true
    vi.stubEnv('NUXT_PUBLIC_CONVEX_URL', 'https://ci-parity.convex.cloud')
    convexMock.queryFn.mockResolvedValue(buildVerifiedProjection())

    const mod = await import('./verify.get')
    mod.configureCompetenceVerifyRateLimitForTests({ windowMs: 60_000, maxRequestsPerIp: 2 })

    for (let i = 0; i < 2; i++) {
      const okCtx = createMockEvent({ headers: { 'cf-connecting-ip': '203.0.113.77' } })
      await mod.default(okCtx.event)
      expect(okCtx.getStatus()).toBe(200)
    }

    const limitedCtx = createMockEvent({ headers: { 'cf-connecting-ip': '203.0.113.77' } })
    const limitedBody = await mod.default(limitedCtx.event) as Record<string, unknown>
    expect(limitedCtx.getStatus()).toBe(429)
    expect(limitedCtx.getHeaders()['cache-control']).toBe('no-store')
    expect(Number(limitedCtx.getHeaders()['retry-after'])).toBeGreaterThanOrEqual(1)
    expect(JSON.stringify(limitedBody)).not.toContain(VALID_REF)
    expect(Object.keys(limitedBody).every(key => (PUBLIC_COMPETENCE_VERIFICATION_ALLOWED_KEYS as readonly string[]).includes(key))).toBe(true)
    expect('error' in limitedBody).toBe(false)
    expect(limitedBody).toEqual({
      schemaVersion: COMPETENCE_LINK_SCHEMA_VERSION,
      issuer: COMPETENCE_LINK_ISSUER,
      credentialRef: null,
      status: 'unavailable',
      verified: false,
      reason: 'withdrawal_authority_unavailable',
      reissuanceRequired: false,
      verifiedAt: BASE_NOW_MS,
    })
  })

  test('E2E: exact opaqueUrl issued by api.learnM5Capstones.issueCompetenceLink resolves and verifies 200 OK through GET /api/learn/v2/competence/verify (Fix #5)', async () => {
    m5Flags.appliedCapstones = true
    m5Flags.verifiableCompetenceLinks = true
    vi.stubEnv('LEARN_V2_ENABLED', 'true')
    vi.stubEnv('NUXT_PUBLIC_CONVEX_URL', 'https://ci-parity.convex.cloud')
    vi.stubEnv('LEARN_M5_COMPETENCE_SIGNING_MASTER_KEY', 'm5-e2e-verify-master-key-0123456789abcdef')

    const rawModules = import.meta.glob(['../../../../../convex/**/*.ts', '!../../../../../convex/**/*.test.ts'])
    const modules = Object.fromEntries(
      Object.entries(rawModules).map(([path, loader]) => [path.replace('../../../../../convex/', './'), loader]),
    )
    const t = convexTest(schema, modules)
    const userId = 'https://auth.budds.test|e2e-verify-owner'
    const owner = t.withIdentity({ tokenIdentifier: userId, name: 'E2E Owner', email: 'e2e@example.com' })
    const SOURCE_URL = 'https://raft.github.io/raft.pdf'

    phaseGFlags.enabled = true
    try {
      await t.mutation(internal.learnPhaseGSearch.storeVerifiedSharedPublicSource, {
        canonicalUrl: SOURCE_URL,
        publicLocator: SOURCE_URL,
        title: 'Consensus Protocol Paper',
        attribution: 'Open Systems Archive',
        license: 'CC-BY-4.0',
        licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
        rightsProvenance: 'html_license',
        contentHash: 'e'.repeat(64),
        contentType: 'text/html',
        verifiedExcerpt: 'Replicated state machines preserve log matching across partitions.',
        expectedRightsRevision: 0,
      })
    }
    finally {
      phaseGFlags.enabled = false
    }

    await t.mutation(internal.learnM5Capstones.rotateCompetenceSigningKey, {
      keyId: 'budds-e2e-ed25519-v1',
      nowMs: BASE_NOW_MS,
    })

    const seeded = await t.run(async (ctx) => {
      await ctx.db.insert('users', {
        tokenIdentifier: userId,
        name: 'E2E Owner',
        email: 'e2e@example.com',
        learnV2Entitlement: { enabled: true, updatedAt: BASE_NOW_MS },
      })
      const m = await seedMeasurementStorage(ctx, userId)
      const { learningVoidId, blueprintRevisionId, objectiveId } = m.scope
      await ctx.db.patch(learningVoidId, {
        title: 'Distributed Storage Systems',
        activeBlueprintRevisionId: blueprintRevisionId,
      })
      const milestoneId = await ctx.db.insert('learnMilestones', {
        userId,
        blueprintRevisionId,
        stableKey: 'ms-e2e-consensus',
        order: 0,
        title: 'Milestone 3 Consensus and Crash Recovery',
      })
      await ctx.db.patch(objectiveId, {
        milestoneId,
        stableKey: 'obj-e2e-raft',
        title: 'Raft Consensus and WAL Durability',
        capability: 'Applied Distributed Storage Raft Consensus and WAL Durability',
      })
      await ctx.db.insert('learnM5CompetenceApprovedLabels', {
        labelKey: 'ms-e2e-consensus::obj-e2e-raft',
        milestoneStableKey: 'ms-e2e-consensus',
        objectiveStableKey: 'obj-e2e-raft',
        capabilityLabel: 'Applied Distributed Storage Raft Consensus and WAL Durability',
        milestoneTitle: 'Milestone 3 Consensus and Crash Recovery',
        catalogSource: 'server_approved_catalog',
        status: 'approved',
        approvedAtMs: BASE_NOW_MS - 100_000,
        createdAt: BASE_NOW_MS - 100_000,
        updatedAt: BASE_NOW_MS - 100_000,
      })
      const sourceIdentityId = await ctx.db.insert('learnSourceIdentities', {
        userId,
        learningVoidId,
        origin: 'open_database',
        externalKey: 'ext-e2e-raft',
        canonicalUrl: SOURCE_URL,
        publicLocator: SOURCE_URL,
        title: 'Raft Consensus Paper',
      })
      const sourceSnapshotId = await ctx.db.insert('learnSourceSnapshots', {
        userId,
        learningVoidId,
        sourceIdentityId,
        revision: 1,
        recordRevision: 1,
        status: 'user_accepted',
        effectiveStatus: 'user_accepted',
        conflictStatus: 'clear',
        rightsStatus: 'permitted',
        contentHash: 'e'.repeat(64),
        publicLocator: SOURCE_URL,
        privateLocator: SOURCE_URL,
        createdAt: BASE_NOW_MS - 60_000,
        updatedAt: BASE_NOW_MS - 60_000,
      })
      await ctx.db.insert('learnMasteryLadderRecords', {
        userId,
        scopeKey: `scope:${objectiveId}`,
        learningVoidId,
        blueprintRevisionId,
        objectiveId,
        assessmentVersion: LEARN_V2_ASSESSMENT_V2_VERSION,
        thresholdPolicyVersion: LEARN_V2_MASTERY_LADDER_THRESHOLD_VERSION,
        transitionPolicyVersion: LEARN_V2_MASTERY_LADDER_TRANSITION_VERSION,
        rung: 'retained',
        liveReadiness: true,
        evidenceAvailability: 'available',
        proofSequenceEpoch: 1,
        recordRevision: 1,
        lastDecisionSequence: 1,
        independentBasis: [],
        retainedBasis: [],
        createdAt: BASE_NOW_MS - 60_000,
        updatedAt: BASE_NOW_MS - 10_000,
      })
      const templateOpp = (await ctx.db.get(m.rows.learnAssessmentOpportunities))!
      const { _id: _oId, _creationTime: _oCt, submissionId: _s, deliveryGrantId: _g, authoritativeAttemptId: _a, ...oppRest } = templateOpp
      const defenseOpportunityId = await ctx.db.insert('learnAssessmentOpportunities', {
        ...oppRest,
        phase: 'ready',
        createdAt: BASE_NOW_MS - 1_000,
      })
      return { learningVoidId, blueprintRevisionId, milestoneId, objectiveId, sourceSnapshotId, defenseOpportunityId, baseRows: m.rows }
    })

    const attach = await owner.mutation(api.learnM5Capstones.attachCapstoneDeliverable, {
      learningVoidId: seeded.learningVoidId,
      blueprintRevisionId: seeded.blueprintRevisionId,
      milestoneId: seeded.milestoneId,
      objectiveId: seeded.objectiveId,
      capstoneId: 'cap-e2e-raft',
      kind: 'github_repo',
      title: 'Fault-Tolerant Raft WAL Engine',
      summary: 'Implements leader append pipeline and deterministic log recovery.',
      artifactUrl: 'https://github.com/learner-lab/raft-wal-engine',
      revisionPinKind: 'git_commit_sha',
      artifactRevision: '9f4c2a8e1b0d7c3f4a19e2d8b6c5a4f3e2d1c0b9',
      deliverableSha256: '7d3a91c4e802f6b19a03d7e4c5128a6b0f9e4d3c2b1a0987654321fedcbab51f',
      sourceCanonicalUrls: [SOURCE_URL],
    })
    expect(attach.ok).toBe(true)
    if (!attach.ok) throw new Error('expected attach ok')
    const artifactId = attach.capstoneArtifactId

    const handoff = await owner.mutation(api.learnM5Capstones.openSealedDefenseHandoff, {
      capstoneArtifactId: artifactId,
      defenseOpportunityId: seeded.defenseOpportunityId,
    })
    expect(handoff.ok).toBe(true)

    const defense = await t.run(async (ctx) => {
      const templateResp = (await ctx.db.get(seeded.baseRows.learnResponses))!
      const { _id: _rId, _creationTime: _rCt, ...respRest } = templateResp
      if (!('assessmentOpportunityId' in respRest)) throw new Error('expected v2 assessment response')
      const acceptedAt = BASE_NOW_MS + 2_000
      const defenseSubmissionId = await ctx.db.insert('learnResponses', {
        ...respRest,
        assessmentOpportunityId: seeded.defenseOpportunityId,
        acceptedAt,
        evidenceStatus: 'available',
        currentEligibility: 'eligible',
        assistanceSnapshot: { ...respRest.assistanceSnapshot, state: 'unassisted' },
        validitySnapshot: { ...respRest.validitySnapshot, status: 'valid', masteryEligible: true },
      })
      const defenseAttemptId = await ctx.db.insert('masteryAttempts', {
        userId,
        blueprintRevisionId: seeded.blueprintRevisionId,
        objectiveId: seeded.objectiveId,
        kind: 'independent_application',
        attemptedAt: acceptedAt + 100,
        idempotencyKey: 'e2e-def-attempt-1',
        serverScorePercent: 92,
        allEssentialCriteriaMet: true,
        submissionId: defenseSubmissionId,
        assessmentOpportunityId: seeded.defenseOpportunityId,
        sourceSnapshotIdsJson: JSON.stringify([seeded.sourceSnapshotId]),
      })
      const templateExec = (await ctx.db.get(seeded.baseRows.learnScoringExecutions))!
      const { _id: _eId, _creationTime: _eCt, ...execRest } = templateExec
      await ctx.db.insert('learnScoringExecutions', {
        ...execRest,
        assessmentOpportunityId: seeded.defenseOpportunityId,
        submissionId: defenseSubmissionId,
        authoritativeAttemptId: defenseAttemptId,
        outcome: 'validated',
        evidenceStatus: 'available',
        allEssentialCriteriaMet: true,
        verdict: { criterionResults: [{ key: 'core', awarded: true }], misconceptionTags: [], scorePercent: 92, verdictDigest: 'e2e-verdict-digest', responseDigest: 'e2e-answer-hash' },
        committedAt: acceptedAt + 200,
      })
      await ctx.db.insert('learnResponseEvidenceLinks', {
        storageVersion: 'learn-v2.measurement-storage.v1',
        userId,
        learningVoidId: seeded.learningVoidId,
        submissionId: defenseSubmissionId,
        aggregate: { learningVoidId: seeded.learningVoidId },
        evidenceStatus: 'available',
        dependency: { kind: 'snapshot', sourceSnapshotId: seeded.sourceSnapshotId, sourceSnapshotRevision: 1, sourceRecordRevision: 1, supportManifestDigest: 'e2e-support-digest' },
        createdAt: acceptedAt,
      })
      await ctx.db.patch(seeded.defenseOpportunityId, {
        phase: 'scored_pass',
        submissionId: defenseSubmissionId,
        authoritativeAttemptId: defenseAttemptId,
      })
      return { defenseSubmissionId, defenseAttemptId }
    })

    vi.setSystemTime(BASE_NOW_MS + 10_000)
    const award = await owner.mutation(api.learnM5Capstones.awardCapstoneFromSealedDefense, {
      capstoneArtifactId: artifactId,
      defenseSubmissionId: defense.defenseSubmissionId,
      defenseAttemptId: defense.defenseAttemptId,
    })
    expect(award).toMatchObject({ ok: true, awarded: true })

    const issued = await owner.mutation(api.learnM5Capstones.issueCompetenceLink, {
      capstoneArtifactId: artifactId,
      learnerConsentGranted: true,
    })
    expect(issued.ok).toBe(true)
    if (!issued.ok) throw new Error('expected issue ok')
    expect(issued.opaqueUrl).toBe(buildCompetenceVerificationUrl(issued.credentialRef))
    const parsedUrl = new URL(issued.opaqueUrl)
    expect(parsedUrl.origin).toBe(COMPETENCE_LINK_ISSUER)
    expect(parsedUrl.pathname).toBe(COMPETENCE_LINK_VERIFY_PATH)
    expect(parsedUrl.searchParams.get('ref')).toBe(issued.credentialRef)

    // Route the EXACT issued URL path + query string into GET /api/learn/v2/competence/verify backed by real Convex verifyCompetenceLink
    convexMock.queryFn.mockImplementation((_ref: unknown, args: { credentialRef: string }) =>
      t.query(api.learnM5Capstones.verifyCompetenceLink, args),
    )
    const ctx = createMockEvent({
      path: `${parsedUrl.pathname}${parsedUrl.search}`,
      headers: { 'cf-connecting-ip': '203.0.113.99' },
    })
    const handler = (await import('./verify.get')).default
    const body = await handler(ctx.event) as Record<string, unknown>

    expect(ctx.getStatus()).toBe(200)
    expect(ctx.getHeaders()['cache-control']).toBe('no-store')
    expect(convexMock.setAuthCalls).toBe(0)
    expect(Object.keys(body).every(key => (PUBLIC_COMPETENCE_VERIFICATION_ALLOWED_KEYS as readonly string[]).includes(key))).toBe(true)
    expect(body).toMatchObject({
      verified: true,
      status: 'verified',
      credentialRef: issued.credentialRef,
      capabilityLabel: 'Applied Distributed Storage Raft Consensus and WAL Durability',
      milestoneTitle: 'Milestone 3 Consensus and Crash Recovery',
    })
  }, 20_000)

  test('fails closed with 503 and no-store when Convex URL is unconfigured', async () => {
    m5Flags.appliedCapstones = true
    m5Flags.verifiableCompetenceLinks = true
    vi.stubEnv('NUXT_PUBLIC_CONVEX_URL', '')
    vi.stubEnv('CONVEX_URL', '')

    const ctx = createMockEvent({ runtimeConvexUrl: '' })
    const handler = (await import('./verify.get')).default
    const body = await handler(ctx.event)
    expect(ctx.getStatus()).toBe(503)
    expect(ctx.getHeaders()['cache-control']).toBe('no-store')
    expect(body).toMatchObject({ status: 'unavailable', verified: false, credentialRef: null })
    expect(convexMock.queryFn).not.toHaveBeenCalled()
  })
})
