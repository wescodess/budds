/// <reference types="vite/client" />
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { convexTest } from 'convex-test'
import { unzipSync, strFromU8 } from 'fflate'
import ts from 'typescript'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { api, internal } from '../../convex/_generated/api'
import schema from '../../convex/schema'
import { LEARN_TEACHING_CONTRACTS, LEARN_TEACHING_EXECUTION_REF_VERSION, LEARN_TEACHING_MEMBERSHIP_VERSION } from '../../convex/lib/learnV2TeachingEpochContract'
import { LEARN_TEACHING_FIELD_CLASSIFICATION } from '../../convex/lib/learnV2TeachingFieldClassification'
import ordinaryRegistrations from '../../tests/fixtures/learn-v2-pilot-cost/ordinary-registrations.json'
import internalGoldens from '../../tests/fixtures/learn-v2-pilot-cost/dev-640baa23-internal.json'
import { workerParityRegistrations } from '../../tests/support/ordinary-parity-inventory'

vi.mock('../../shared/learn-v2-measurement-storage-manifest', async importOriginal => {
  const original = await importOriginal<typeof import('../../shared/learn-v2-measurement-storage-manifest')>()
  return { ...original, LEARN_MEASUREMENT_CAPABILITIES: { enrollment: false, delivery: false, responses: false, scoring: false, reports: false, todayCanvasChecks: false } }
})
vi.mock('../../shared/learn-phase-e-capabilities', async importOriginal => {
  const original = await importOriginal<typeof import('../../shared/learn-phase-e-capabilities')>()
  return { ...original, HAS_PHASE_E_CAPABILITIES: false, LEARN_PHASE_E_CAPABILITIES: { conceptIdentity: false, fsrsReviewClock: false, masteryLadder: false, learnerModel: false, learnerBriefModelContext: false, proofOfLearningUi: false } }
})
vi.mock('../../shared/learn-phase-g-capabilities', async importOriginal => {
  const original = await importOriginal<typeof import('../../shared/learn-phase-g-capabilities')>()
  return { ...original, HAS_PHASE_G_CAPABILITIES: false, LEARN_PHASE_G_CAPABILITIES: Object.fromEntries(Object.keys(original.LEARN_PHASE_G_CAPABILITIES).map(key => [key, false])) }
})
vi.mock('../../convex/lib/learnV2TeachingEpochRegistry', async importOriginal => {
  const original = await importOriginal<typeof import('../../convex/lib/learnV2TeachingEpochRegistry')>()
  return { ...original, APPROVED_LEARN_TEACHING_EPOCHS: [], PRIOR_APPROVED_LEARN_TEACHING_EPOCH_REFS: [], FROZEN_LEARN_TEACHING_EPOCH_REGISTRY: original.buildLearnTeachingEpochRegistry([]), LEARN_TEACHING_ADMISSION_CONTROLS: { phaseDAdmission: false, phaseDCanvasAdmission: false, phaseEAdmission: false }, getFrozenLearnTeachingEpoch: () => null }
})
vi.mock('../../convex/lib/learnV2TeachingEpochFlag', () => ({ HAS_APPROVED_LEARN_TEACHING_EPOCHS: false }))

const root = fileURLToPath(new URL('../../', import.meta.url))
const convexModules = import.meta.glob('../../convex/**/*.ts')
const productionModules = import.meta.glob([
  '../../convex/**/*.{ts,tsx,js,jsx,mjs,mts,cjs,cts}',
  '!../../convex/**/*.*.*',
  '!../../convex/_generated/**',
])

// Seeded from #620's registered inventory (ordinary-registrations, dev-640baa23-internal,
// and workerParityRegistrations). Every D1 slice adds its own registered functions here
// and verifies capability-off behavior against the pinned corpus.
const D1_REGISTERED_FUNCTIONS: Readonly<Record<string, 'slice2_internal_binder' | 'slice3_versioned_teaching' | 'slice4_versioned_teaching' | 'slice5_versioned_teaching' | 'slice6_versioned_teaching'>> = {
  'learnV2Teaching:acceptBlueprintMap': 'slice4_versioned_teaching',
  'learnV2Teaching:acceptMasterySubmission': 'slice5_versioned_teaching',
  'learnV2Teaching:acceptPlanPreview': 'slice4_versioned_teaching',
  'learnV2Teaching:acceptResponse': 'slice5_versioned_teaching',
  'learnV2Teaching:admitHelp': 'slice6_versioned_teaching',
  'learnV2Teaching:applyOverride': 'slice3_versioned_teaching',
  'learnV2Teaching:attachReadySession': 'slice3_versioned_teaching',
  'learnV2Teaching:authorizeAssistance': 'slice6_versioned_teaching',
  'learnV2Teaching:authorizePostSealPractice': 'slice6_versioned_teaching',
  'learnV2Teaching:beginTreatmentMasteryScoring': 'slice5_versioned_teaching',
  'learnV2Teaching:commitTreatmentBlueprintCandidate': 'slice4_versioned_teaching',
  'learnV2Teaching:completeCalibration': 'slice5_versioned_teaching',
  'learnV2Teaching:configureBlueprintIntent': 'slice4_versioned_teaching',
  'learnV2Teaching:continueDraft': 'slice3_versioned_teaching',
  'learnV2Teaching:createBlueprintDraft': 'slice3_versioned_teaching',
  'learnV2Teaching:createLearningVoid': 'slice3_versioned_teaching',
  'learnV2Teaching:createPlanPreview': 'slice4_versioned_teaching',
  'learnV2Teaching:createThreadDraft': 'slice3_versioned_teaching',
  'learnV2Teaching:deliverFormativeFeedback': 'slice5_versioned_teaching',
  'learnV2Teaching:deliverHelp': 'slice6_versioned_teaching',
  'learnV2Teaching:deliverOpportunityAssistance': 'slice5_versioned_teaching',
  'learnV2Teaching:editPlanPreview': 'slice4_versioned_teaching',
  'learnV2Teaching:enrollMeasurementProspect': 'slice5_versioned_teaching',
  'learnV2Teaching:executeTreatmentSessionContentGeneration': 'slice4_versioned_teaching',
  'learnV2Teaching:expireTreatmentProposal': 'slice4_versioned_teaching',
  'learnV2Teaching:forkBlueprintDraft': 'slice3_versioned_teaching',
  'learnV2Teaching:getAssessment': 'slice5_versioned_teaching',
  'learnV2Teaching:getAssessmentState': 'slice5_versioned_teaching',
  'learnV2Teaching:getBlueprintGenerationJob': 'slice4_versioned_teaching',
  'learnV2Teaching:getBlueprintMap': 'slice4_versioned_teaching',
  'learnV2Teaching:getBlueprintRevision': 'slice3_versioned_teaching',
  'learnV2Teaching:getCanvas': 'slice3_versioned_teaching',
  'learnV2Teaching:getDiagnosticCanvas': 'slice3_versioned_teaching',
  'learnV2Teaching:getFormativeFeedback': 'slice5_versioned_teaching',
  'learnV2Teaching:getFormativeStageState': 'slice5_versioned_teaching',
  'learnV2Teaching:getIndependentApplicationPrompt': 'slice5_versioned_teaching',
  'learnV2Teaching:getInitialDecision': 'slice3_versioned_teaching',
  'learnV2Teaching:getLearningVoid': 'slice3_versioned_teaching',
  'learnV2Teaching:getMission': 'slice4_versioned_teaching',
  'learnV2Teaching:getPlanPreview': 'slice4_versioned_teaching',
  'learnV2Teaching:getPostSealCitationSource': 'slice6_versioned_teaching',
  'learnV2Teaching:getPostSealTeaching': 'slice6_versioned_teaching',
  'learnV2Teaching:getResponseState': 'slice5_versioned_teaching',
  'learnV2Teaching:getSessionCandidate': 'slice4_versioned_teaching',
  'learnV2Teaching:getSessionContent': 'slice4_versioned_teaching',
  'learnV2Teaching:getThread': 'slice3_versioned_teaching',
  'learnV2Teaching:getThreadDraft': 'slice3_versioned_teaching',
  'learnV2Teaching:getToday': 'slice4_versioned_teaching',
  'learnV2Teaching:getTreatmentCalibrationScoringInput': 'slice5_versioned_teaching',
  'learnV2Teaching:getTreatmentMasteryScoringInput': 'slice5_versioned_teaching',
  'learnV2Teaching:getTreatmentMasterySubmissionScoringState': 'slice5_versioned_teaching',
  'learnV2Teaching:getTreatmentProjectionInput': 'slice4_versioned_teaching',
  'learnV2Teaching:getTreatmentSealedMasteryScoringInput': 'slice5_versioned_teaching',
  'learnV2Teaching:getTreatmentSessionContentInput': 'slice4_versioned_teaching',
  'learnV2Teaching:grantAssessmentDelivery': 'slice5_versioned_teaching',
  'learnV2Teaching:listCalendarProjections': 'slice4_versioned_teaching',
  'learnV2Teaching:listCalendarProposals': 'slice4_versioned_teaching',
  'learnV2Teaching:listHub': 'slice4_versioned_teaching',
  'learnV2Teaching:markExpiredSessionsMissed': 'slice4_versioned_teaching',
  'learnV2Teaching:markStudySessionMissed': 'slice4_versioned_teaching',
  'learnV2Teaching:markTreatmentBlueprintProviderDispatchStarted': 'slice4_versioned_teaching',
  'learnV2Teaching:openIndependentApplication': 'slice5_versioned_teaching',
  'learnV2Teaching:openPostSealPractice': 'slice6_versioned_teaching',
  'learnV2Teaching:prepareInitialDecision': 'slice3_versioned_teaching',
  'learnV2Teaching:projectSession': 'slice4_versioned_teaching',
  'learnV2Teaching:publishPostSealFeedback': 'slice6_versioned_teaching',
  'learnV2Teaching:publishTreatmentPostSealTeaching': 'slice6_versioned_teaching',
  'learnV2Teaching:recordAssistanceUse': 'slice5_versioned_teaching',
  'learnV2Teaching:recordAssistanceUseTeachingSubtransaction': 'slice5_versioned_teaching',
  'learnV2Teaching:recordDiagnosticRendered': 'slice3_versioned_teaching',
  'learnV2Teaching:recordMeaningfulActivityStarted': 'slice4_versioned_teaching',
  'learnV2Teaching:recordTreatmentExternalChange': 'slice4_versioned_teaching',
  'learnV2Teaching:recordTreatmentMasteryAttempt': 'slice5_versioned_teaching',
  'learnV2Teaching:recoverTreatmentDueWork': 'slice5_versioned_teaching',
  'learnV2Teaching:recoverTreatmentMasteryScoringJob': 'slice5_versioned_teaching',
  'learnV2Teaching:recoverTreatmentSessionContentJob': 'slice4_versioned_teaching',
  'learnV2Teaching:reflowFutureIncomplete': 'slice4_versioned_teaching',
  'learnV2Teaching:rejectCalendarProposal': 'slice4_versioned_teaching',
  'learnV2Teaching:replaceDraftMap': 'slice4_versioned_teaching',
  'learnV2Teaching:reserveTreatmentProjection': 'slice4_versioned_teaching',
  'learnV2Teaching:resolveClarification': 'slice3_versioned_teaching',
  'learnV2Teaching:retrySessionContentGeneration': 'slice4_versioned_teaching',
  'learnV2Teaching:scoreMasterySubmission': 'slice5_versioned_teaching',
  'learnV2Teaching:setIntent': 'slice3_versioned_teaching',
  'learnV2Teaching:startBlueprintGeneration': 'slice4_versioned_teaching',
  'learnV2Teaching:startStudySession': 'slice4_versioned_teaching',
  'learnV2Teaching:submitCalibrationAttempt': 'slice5_versioned_teaching',
  'learnV2Teaching:submitDiagnosticResponse': 'slice3_versioned_teaching',
  'learnV2Teaching:submitMasteryAttempt': 'slice5_versioned_teaching',
  'learnV2Teaching:terminalizeOpportunityAuthority': 'slice5_versioned_teaching',
  'learnV2Teaching:terminalizeResponse': 'slice5_versioned_teaching',
  'learnV2Teaching:transitionBlueprintRevision': 'slice3_versioned_teaching',
  'learnV2Teaching:transitionLearningVoid': 'slice3_versioned_teaching',
  'learnV2Teaching:transitionTreatmentCalibrationScoring': 'slice5_versioned_teaching',
  'learnV2Teaching:transitionTreatmentMasteryScoringJob': 'slice5_versioned_teaching',
  'learnV2Teaching:transitionTreatmentProjection': 'slice4_versioned_teaching',
  'learnV2Teaching:transitionTreatmentSealedMasteryScoring': 'slice5_versioned_teaching',
  'learnV2Teaching:transitionTreatmentSessionContentJob': 'slice4_versioned_teaching',
  'learnV2Teaching:updateLearningVoidDraft': 'slice3_versioned_teaching',
  'learnV2Teaching:upgradeLegacyCourse': 'slice3_versioned_teaching',
  'learnV2TeachingMembership:bindAccountTeachingMembership': 'slice2_internal_binder',
}

// Seeded from #620's Nitro API route audit (server/api/pilot-space-inventory.test.ts).
// Every live route must be explicitly classified as teaching_surface or non_teaching.
const D1_NITRO_ROUTE_CLASSIFICATION: Readonly<Record<string, 'teaching_surface' | 'non_teaching'>> = {
  'api/audio-overview/generate.post.ts': 'teaching_surface',
  'api/audio-overview/interject.post.ts': 'teaching_surface',
  'api/audio-overview/interjections/[interjectionId]/index.delete.ts': 'teaching_surface',
  'api/audio-overview/interjections/[interjectionId]/media.get.ts': 'teaching_surface',
  'api/audio-overview/jobs/step.post.ts': 'teaching_surface',
  'api/audio-overview/media/[artifactId].get.ts': 'teaching_surface',
  'api/audio-overview/public/[token]/media.get.ts': 'teaching_surface',
  'api/calendar/callback.get.ts': 'non_teaching',
  'api/calendar/connect.get.ts': 'non_teaching',
  'api/calendar/disconnect.post.ts': 'non_teaching',
  'api/calendar/sync.post.ts': 'non_teaching',
  'api/chat/general.post.ts': 'teaching_surface',
  'api/course/generate-outline.post.ts': 'teaching_surface',
  'api/course/generate-section.post.ts': 'teaching_surface',
  'api/e2e/session.post.ts': 'non_teaching',
  'api/export/me.get.ts': 'teaching_surface',
  'api/flashcards/generate.post.ts': 'teaching_surface',
  'api/learn-v2/calendar/callback.get.ts': 'non_teaching',
  'api/learn-v2/calendar/connect.get.ts': 'non_teaching',
  'api/learn-v2/calendar/disconnect.post.ts': 'non_teaching',
  'api/learn/m3/billing/checkout.post.ts': 'non_teaching',
  'api/learn/m3/billing/portal.post.ts': 'non_teaching',
  'api/learn/m3/billing/webhooks/stripe.post.ts': 'non_teaching',
  'api/learn/m3/byok/credentials.post.ts': 'non_teaching',
  'api/learn/m3/byok/credentials/revoke.post.ts': 'non_teaching',
  'api/learn/m3/byok/openrouter/callback.post.ts': 'non_teaching',
  'api/learn/m3/byok/openrouter/start.post.ts': 'non_teaching',
  'api/learn/section-cache-payload.get.ts': 'teaching_surface',
  'api/learn/tutor.post.ts': 'teaching_surface',
  'api/learn/v2/competence/verify.get.ts': 'non_teaching',
  'api/mcp/oauth/authorize.get.ts': 'non_teaching',
  'api/mcp/oauth/authorize.post.ts': 'non_teaching',
  'api/mcp/oauth/register.post.ts': 'non_teaching',
  'api/mcp/oauth/revoke.post.ts': 'non_teaching',
  'api/mcp/oauth/token.post.ts': 'non_teaching',
  'api/mcp/v1.post.ts': 'non_teaching',
  'api/quiz/assess-attempt.post.ts': 'teaching_surface',
  'api/quiz/generate.post.ts': 'teaching_surface',
  'api/quiz/topics.post.ts': 'teaching_surface',
  'api/rag/chat.post.ts': 'teaching_surface',
  'api/rag/search.post.ts': 'teaching_surface',
  'routes/.well-known/oauth-authorization-server.get.ts': 'non_teaching',
  'routes/.well-known/oauth-protected-resource.get.ts': 'non_teaching',
}

const D1_CONVEX_HTTP_ROUTES: Readonly<Record<string, 'auth' | 'calendar_webhook' | 'm3_billing_bridge' | 'm3_byok_bridge' | 'm3_mcp_bridge'>> = {
  'GET /.well-known/openid-configuration': 'auth',
  'GET /api/auth/*': 'auth',
  'POST /api/auth/*': 'auth',
  'POST /learn-m3/billing/bridge': 'm3_billing_bridge',
  'POST /learn-m3/byok/bridge': 'm3_byok_bridge',
  'POST /learn-m3/mcp/bridge': 'm3_mcp_bridge',
  'POST /learn-v2/calendar/webhook': 'calendar_webhook',
}

// Indirect stored-reference consumers seeded from #620 (to be wired for D1 target guards in slices 3-6).
const D1_INDIRECT_CONSUMERS: readonly string[] = [
  'audioOverviewJobs:adoptLegacyRequest',
  'courseSections:completeSection',
  'courseSections:finalizeSectionGeneration',
  'courseSections:get',
  'courseSections:getDelivery',
  'courseSections:getForGeneration',
  'courseSections:getNextSection',
  'courseSections:getNextSectionDelivery',
  'courseSections:getOfflineCachePayload',
  'courseSections:getOfflineCachePayloadDelivery',
  'courseSections:listByCourse',
  'courseSections:listByCourseDelivery',
  'courseSections:markReady',
  'courseSections:remove',
  'courseSections:reviewSection',
  'courseSections:setOfflineAvailable',
  'courseSections:updateKnowledgeType',
  'courseSections:updateOrder',
  'courseSections:updateTitle',
  'learnAdaptive:recordContribution',
  'quizzes:createWithQuestions',
]

const zipMock = vi.hoisted(() => ({
  owner: null as ReturnType<ReturnType<typeof convexTest>['withIdentity']> | null,
}))

vi.mock('convex/browser', () => ({
  ConvexHttpClient: class {
    setAuth() {}
    query(ref: Parameters<NonNullable<typeof zipMock.owner>['query']>[0], args: Record<string, unknown>) {
      return zipMock.owner!.query(ref, args as never)
    }

    mutation(ref: Parameters<NonNullable<typeof zipMock.owner>['mutation']>[0], args: Record<string, unknown>) {
      return zipMock.owner!.mutation(ref, args as never)
    }
  },
}))

vi.mock('../utils/rate-limit', () => ({
  requireRateLimit: vi.fn(async () => {}),
}))

async function discoverLiveConvexRegistrations(): Promise<string[]> {
  vi.stubEnv('SITE_URL', 'https://d1-parity.example')
  vi.stubEnv('BETTER_AUTH_SECRET', 'd1-registered-parity-fixture-only-0000')
  for (const key of [
    '../../convex/lib/learnV2TeachingEpochFlag.ts',
    '../../convex/lib/learnV2TeachingEpochRegistry.ts',
  ]) {
    if (key in productionModules) await productionModules[key]!()
  }
  const discovered = await Promise.all(
    Object.entries(productionModules).map(async ([path, load]) => {
      const module = path.replace(/^\.\.\/\.\.\/convex\//u, '').replace(/\.[^.]+$/u, '')
      const exports = await load() as Record<string, unknown>
      return Object.entries(exports).flatMap(([name, value]) =>
        typeof value === 'function'
        && 'exportArgs' in value
        && (('isPublic' in value && value.isPublic === true) || ('isInternal' in value && value.isInternal === true))
          ? [`${module}:${name}`]
          : [],
      )
    }),
  )
  return discovered.flat().sort()
}

afterEach(() => {
  zipMock.owner = null
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('D1 registered capability-off parity inventory (seeded from #620)', () => {
  test('enumerates every live Convex public/internal registration, Nitro route, Convex HTTP route, and indirect consumer', { timeout: 60_000 }, async () => {
    const liveConvex = await discoverLiveConvexRegistrations()
    const seededConvex = new Set<string>([
      ...Object.entries(ordinaryRegistrations).flatMap(([module, names]) => names.map(name => `${module}:${name}`)),
      ...Object.keys(internalGoldens),
      ...workerParityRegistrations,
      ...Object.keys(D1_REGISTERED_FUNCTIONS),
    ])

    const unclassifiedConvex = liveConvex.filter(name => !seededConvex.has(name))
    expect(unclassifiedConvex, 'New Convex registration missing from D1 parity inventory').toEqual([])

    const liveSet = new Set(liveConvex)
    const staleConvex = [...seededConvex].filter(name => !liveSet.has(name))
    expect(staleConvex, 'Stale D1 parity entry without a live Convex registration').toEqual([])

    for (const indirect of D1_INDIRECT_CONSUMERS) {
      expect(liveSet.has(indirect), `Indirect consumer missing live registration: ${indirect}`).toBe(true)
    }

    // Nitro API and route files must match the D1 route classification 1:1.
    const serverDir = resolve(root, 'server')
    const nitroFiles = ts.sys
      .readDirectory(serverDir, ['.js', '.mjs', '.cjs', '.ts', '.mts', '.cts', '.tsx', '.jsx'], ['**/*.test.ts'], ['api/**/*', 'routes/**/*', 'routes/.well-known/**/*'])
      .map(path => relative(serverDir, path))
      .sort()
    expect(nitroFiles).toEqual(Object.keys(D1_NITRO_ROUTE_CLASSIFICATION).sort())

    // Convex HTTP routes must match the audited non-teaching/auth classification 1:1.
    const { default: http } = await import('../../convex/http')
    const liveHttp = http.getRoutes().map(([path, method]) => `${method} ${path}`).sort()
    expect(liveHttp).toEqual(Object.keys(D1_CONVEX_HTTP_ROUTES).sort())
  })

  test('executes D1 slice 2 internal binder fail-closed with zero DB reads, writes, or scheduled work when capabilities are off', async () => {
    const t = convexTest({ schema, modules: convexModules, transactionLimits: true })
    const userId = 'https://d1-parity.example|ordinary-owner'
    await t.withIdentity({ tokenIdentifier: userId, name: 'Ordinary Owner', email: 'ordinary@example.com' })
      .mutation(api.users.upsertUser, {})

    const { result, metrics } = await t.mutation(async (ctx) => {
      const result = await ctx.runMutation(
        internal.learnV2TeachingMembership.bindAccountTeachingMembership,
        {
          tokenIdentifier: userId,
          arm: 'treatment',
          epochId: 'd1.unapproved.v1',
          digest: `sha256:${'a'.repeat(64)}`,
        },
      )
      return { result, metrics: await ctx.meta.getTransactionMetrics() }
    })

    expect(result).toEqual({ kind: 'unavailable', reason: 'unapproved_epoch' })
    expect(metrics.documentsRead.used).toBe(0)
    expect(metrics.bytesRead.used).toBe(0)
    expect(metrics.documentsWritten.used).toBe(0)
    expect(metrics.functionsScheduled.used).toBe(0)
  })

  test('executes all D1 slice 3 versioned teaching registrations fail-closed with bounded reads and zero writes when capabilities are off', async () => {
    vi.stubEnv('LEARN_V2_ENABLED', 'true')
    const t = convexTest({ schema, modules: convexModules, transactionLimits: true })
    const userId = 'https://d1-parity.example|slice3-ordinary-owner'
    const owner = t.withIdentity({ tokenIdentifier: userId, name: 'Ordinary Owner', email: 'ordinary@example.com' })
    await owner.mutation(api.users.upsertUser, {})
    await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: userId, enabled: true })
    await owner.mutation(internal.learnAdaptiveAccess.setCohortEntitlement, { enabled: true })
    const seeded = await t.run(async (ctx) => {
      const now = 1_800_000_000_000
      const folderId = await ctx.db.insert('folders', { userId, name: 'Physics', documentCount: 0 })
      const courseId = await ctx.db.insert('courses', {
        userId,
        folderId,
        title: 'Legacy Physics',
        sourceType: 'folder',
        sourceConfidence: { docCount: 0, webPercent: 0 },
        pace: 'steady',
        outlineSections: [{ title: 'Intro', description: 'Basics', knowledgeType: 'factual', order: 1 }],
        completedSectionCount: 0,
        totalSectionCount: 1,
        webSearchEnabled: false,
        status: 'ready',
        createdAt: now,
        updatedAt: now,
      })
      const learningVoidId = await ctx.db.insert('learningVoids', {
        userId,
        folderId,
        title: 'Kinematics',
        status: 'draft',
        revision: 1,
        createdAt: now,
        updatedAt: now,
      })
      const blueprintId = await ctx.db.insert('learnBlueprints', {
        userId,
        learningVoidId,
        revision: 1,
        createdAt: now,
      })
      const blueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', {
        userId,
        blueprintId,
        learningVoidId,
        revision: 1,
        recordRevision: 1,
        status: 'draft',
        createdAt: now,
        updatedAt: now,
      })
      const objectiveId = await ctx.db.insert('learnObjectives', {
        userId,
        blueprintRevisionId,
        order: 0,
        title: 'Velocity',
      })
      const studyPlanId = await ctx.db.insert('studyPlans', {
        userId,
        learningVoidId,
        revision: 1,
        createdAt: now,
      })
      const studyPlanRevisionId = await ctx.db.insert('studyPlanRevisions', {
        userId,
        studyPlanId,
        learningVoidId,
        blueprintRevisionId,
        blueprintRecordRevision: 1,
        revision: 1,
        recordRevision: 1,
        status: 'accepted',
        createdAt: now,
      })
      const studySessionId = await ctx.db.insert('studySessions', {
        userId,
        studyPlanRevisionId,
        primaryObjectiveId: objectiveId,
        status: 'ready',
        revision: 1,
        scheduledStartAt: now,
      })
      const threadId = await ctx.db.insert('learningThreads', {
        userId,
        authorityKind: 'standalone',
        originalNeed: 'Explain velocity',
        outcome: 'Explain velocity',
        outcomeProvenance: 'need_fallback',
        intent: 'understand',
        availableTime: '15',
        sourceScope: { kind: 'none' },
        evidenceState: 'none',
        lifecycle: 'draft',
        revision: 1,
        createdAt: now,
        updatedAt: now,
      })
      return { folderId, courseId, learningVoidId, blueprintRevisionId, studySessionId, threadId }
    })
    const [contract] = LEARN_TEACHING_CONTRACTS

    const calls: Array<{ name: string, run: () => Promise<{ result: unknown, metrics: { documentsRead: { used: number }, bytesRead: { used: number }, databaseQueries: { used: number }, documentsWritten: { used: number }, functionsScheduled: { used: number } } }> }> = [
      {
        name: 'learnV2Teaching:createLearningVoid',
        run: () => owner.mutation(async (ctx) => {
          const result = await ctx.runMutation(api.learnV2Teaching.createLearningVoid, {
            contract,
            folderId: seeded.folderId,
            title: 'Off Void',
            idempotencyKey: 'd1_slice3_off_void',
          })
          return { result, metrics: await ctx.meta.getTransactionMetrics() }
        }),
      },
      {
        name: 'learnV2Teaching:upgradeLegacyCourse',
        run: () => owner.mutation(async (ctx) => {
          const result = await ctx.runMutation(api.learnV2Teaching.upgradeLegacyCourse, {
            contract,
            legacyCourseId: seeded.courseId,
            idempotencyKey: 'd1_slice3_off_upgrade',
          })
          return { result, metrics: await ctx.meta.getTransactionMetrics() }
        }),
      },
      {
        name: 'learnV2Teaching:createBlueprintDraft',
        run: () => owner.mutation(async (ctx) => {
          const result = await ctx.runMutation(api.learnV2Teaching.createBlueprintDraft, {
            contract,
            learningVoidId: seeded.learningVoidId,
            expectedVoidRevision: 1,
            idempotencyKey: 'd1_slice3_off_bp',
          })
          return { result, metrics: await ctx.meta.getTransactionMetrics() }
        }),
      },
      {
        name: 'learnV2Teaching:forkBlueprintDraft',
        run: () => owner.mutation(async (ctx) => {
          const result = await ctx.runMutation(api.learnV2Teaching.forkBlueprintDraft, {
            contract,
            blueprintRevisionId: seeded.blueprintRevisionId,
            expectedRecordRevision: 1,
            expectedVoidRevision: 1,
            idempotencyKey: 'd1_slice3_off_fork',
          })
          return { result, metrics: await ctx.meta.getTransactionMetrics() }
        }),
      },
      {
        name: 'learnV2Teaching:createThreadDraft',
        run: () => owner.mutation(async (ctx) => {
          const result = await ctx.runMutation(api.learnV2Teaching.createThreadDraft, {
            contract,
            need: 'Explain velocity',
            intent: 'understand',
            availableTime: '15',
            sourceScope: { kind: 'none' },
            idempotencyKey: 'd1_slice3_off_thread',
          })
          return { result, metrics: await ctx.meta.getTransactionMetrics() }
        }),
      },
      {
        name: 'learnV2Teaching:attachReadySession',
        run: () => owner.mutation(async (ctx) => {
          const result = await ctx.runMutation(api.learnV2Teaching.attachReadySession, {
            contract,
            studySessionId: seeded.studySessionId,
            expectedSessionRevision: 1,
            idempotencyKey: 'd1_slice3_off_attach',
          })
          return { result, metrics: await ctx.meta.getTransactionMetrics() }
        }),
      },
      {
        name: 'learnV2Teaching:getLearningVoid',
        run: () => owner.query(async (ctx) => {
          const result = await ctx.runQuery(api.learnV2Teaching.getLearningVoid, {
            contract,
            learningVoidId: seeded.learningVoidId,
          })
          return { result, metrics: await ctx.meta.getTransactionMetrics() }
        }),
      },
      {
        name: 'learnV2Teaching:getBlueprintRevision',
        run: () => owner.query(async (ctx) => {
          const result = await ctx.runQuery(api.learnV2Teaching.getBlueprintRevision, {
            contract,
            blueprintRevisionId: seeded.blueprintRevisionId,
          })
          return { result, metrics: await ctx.meta.getTransactionMetrics() }
        }),
      },
      {
        name: 'learnV2Teaching:getThreadDraft',
        run: () => owner.query(async (ctx) => {
          const result = await ctx.runQuery(api.learnV2Teaching.getThreadDraft, {
            contract,
            threadId: seeded.threadId,
          })
          return { result, metrics: await ctx.meta.getTransactionMetrics() }
        }),
      },
      {
        name: 'learnV2Teaching:prepareInitialDecision',
        run: () => owner.mutation(async (ctx) => {
          const result = await ctx.runMutation(api.learnV2Teaching.prepareInitialDecision, {
            contract,
            threadId: seeded.threadId,
            expectedRevision: 1,
            idempotencyKey: 'd1_off_prepare_decision_01',
          })
          return { result, metrics: await ctx.meta.getTransactionMetrics() }
        }),
      },
      {
        name: 'learnV2Teaching:resolveClarification',
        run: () => owner.mutation(async (ctx) => {
          const result = await ctx.runMutation(api.learnV2Teaching.resolveClarification, {
            contract,
            threadId: seeded.threadId,
            expectedRevision: 1,
            idempotencyKey: 'd1_off_resolve_clarification_01',
            resolution: { kind: 'skip' },
          })
          return { result, metrics: await ctx.meta.getTransactionMetrics() }
        }),
      },
      {
        name: 'learnV2Teaching:getInitialDecision',
        run: () => owner.query(async (ctx) => {
          const result = await ctx.runQuery(api.learnV2Teaching.getInitialDecision, {
            contract,
            threadId: seeded.threadId,
          })
          return { result, metrics: await ctx.meta.getTransactionMetrics() }
        }),
      },
      {
        name: 'learnV2Teaching:setIntent',
        run: () => owner.mutation(async (ctx) => {
          const result = await ctx.runMutation(api.learnV2Teaching.setIntent, {
            contract,
            threadId: seeded.threadId,
            intent: 'understand',
            expectedRevision: 1,
            idempotencyKey: 'd1_off_set_intent_01',
          })
          return { result, metrics: await ctx.meta.getTransactionMetrics() }
        }),
      },
      {
        name: 'learnV2Teaching:getThread',
        run: () => owner.query(async (ctx) => {
          const result = await ctx.runQuery(api.learnV2Teaching.getThread, {
            contract,
            threadId: seeded.threadId,
          })
          return { result, metrics: await ctx.meta.getTransactionMetrics() }
        }),
      },
      {
        name: 'learnV2Teaching:getCanvas',
        run: () => owner.query(async (ctx) => {
          const result = await ctx.runQuery(api.learnV2Teaching.getCanvas, {
            contract,
            threadId: seeded.threadId,
          })
          return { result, metrics: await ctx.meta.getTransactionMetrics() }
        }),
      },
      {
        name: 'learnV2Teaching:getDiagnosticCanvas',
        run: () => owner.query(async (ctx) => {
          const result = await ctx.runQuery(api.learnV2Teaching.getDiagnosticCanvas, {
            contract,
            threadId: seeded.threadId,
          })
          return { result, metrics: await ctx.meta.getTransactionMetrics() }
        }),
      },
      {
        name: 'learnV2Teaching:continueDraft',
        run: () => owner.mutation(async (ctx) => {
          const result = await ctx.runMutation(api.learnV2Teaching.continueDraft, {
            contract,
            threadId: seeded.threadId,
            expectedRevision: 1,
            idempotencyKey: 'd1_off_continue_draft_01',
          })
          return { result, metrics: await ctx.meta.getTransactionMetrics() }
        }),
      },
      {
        name: 'learnV2Teaching:recordDiagnosticRendered',
        run: () => owner.mutation(async (ctx) => {
          const result = await ctx.runMutation(api.learnV2Teaching.recordDiagnosticRendered, {
            contract,
            threadId: seeded.threadId,
            activityId: `diagnostic:${String(seeded.threadId)}`,
          })
          return { result, metrics: await ctx.meta.getTransactionMetrics() }
        }),
      },
      {
        name: 'learnV2Teaching:submitDiagnosticResponse',
        run: () => owner.mutation(async (ctx) => {
          const result = await ctx.runMutation(api.learnV2Teaching.submitDiagnosticResponse, {
            contract,
            threadId: seeded.threadId,
            activityId: `diagnostic:${String(seeded.threadId)}`,
            expectedRevision: 1,
            response: 'Off-mode diagnostic response',
            idempotencyKey: 'd1_off_submit_diagnostic_01',
          })
          return { result, metrics: await ctx.meta.getTransactionMetrics() }
        }),
      },
      {
        name: 'learnV2Teaching:applyOverride',
        run: () => owner.mutation(async (ctx) => {
          const result = await ctx.runMutation(api.learnV2Teaching.applyOverride, {
            contract,
            threadId: seeded.threadId,
            activityId: `diagnostic:${String(seeded.threadId)}`,
            option: 'time_15',
            expectedRevision: 1,
            idempotencyKey: 'd1_off_apply_override_01',
          })
          return { result, metrics: await ctx.meta.getTransactionMetrics() }
        }),
      },
    ]

    for (const call of calls) {
      const { result, metrics } = await call.run()
      expect(result, call.name).toEqual({ status: 'unavailable' })
      expect(metrics.documentsRead.used, `${call.name} documentsRead`).toBe(0)
      expect(metrics.bytesRead.used, `${call.name} bytesRead`).toBe(0)
      expect(metrics.databaseQueries.used, `${call.name} databaseQueries`).toBeLessThanOrEqual(
        call.name === 'learnV2Teaching:createThreadDraft' ? 0 : 1,
      )
      expect(metrics.documentsWritten.used, `${call.name} documentsWritten`).toBe(0)
      expect(metrics.functionsScheduled.used, `${call.name} functionsScheduled`).toBe(0)
    }
    const afterCounts = await t.run(async ctx => ({
      voids: (await ctx.db.query('learningVoids').withIndex('by_userId', q => q.eq('userId', userId)).collect()).length,
      revisions: (await ctx.db.query('learnBlueprintRevisions').withIndex('by_userId', q => q.eq('userId', userId)).collect()).length,
      lifecycleReceipts: (await ctx.db.query('learnLifecycleReceipts').withIndex('by_userId', q => q.eq('userId', userId)).collect()).length,
      threads: (await ctx.db.query('learningThreads').withIndex('by_userId', q => q.eq('userId', userId)).collect()).length,
      commandReceipts: (await ctx.db.query('learnActivityCommandReceipts').withIndex('by_userId', q => q.eq('userId', userId)).collect()).length,
    }))
    expect(afterCounts).toEqual({ voids: 1, revisions: 1, lifecycleReceipts: 0, threads: 1, commandReceipts: 0 })
  })

  test('executes all D1 slice 4 versioned teaching registrations fail-closed with bounded reads and zero writes when capabilities are off', async () => {
    vi.stubEnv('LEARN_V2_ENABLED', 'true')
    vi.stubEnv('LEARN_V2_CALENDAR_ENABLED', 'true')
    const t = convexTest({ schema, modules: convexModules, transactionLimits: true })
    const userId = 'https://d1-parity.example|slice4-ordinary-owner'
    const owner = t.withIdentity({ tokenIdentifier: userId, name: 'Ordinary Owner', email: 'ordinary4@example.com' })
    await owner.mutation(api.users.upsertUser, {})
    await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: userId, enabled: true })
    const seeded = await t.run(async (ctx) => {
      const now = 1_800_000_000_000
      const folderId = await ctx.db.insert('folders', { userId, name: 'Physics S4', documentCount: 0 })
      const learningVoidId = await ctx.db.insert('learningVoids', {
        userId, folderId, title: 'Kinematics S4', status: 'draft', revision: 1, createdAt: now, updatedAt: now,
      })
      const blueprintId = await ctx.db.insert('learnBlueprints', { userId, learningVoidId, revision: 1, createdAt: now })
      const blueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', {
        userId, blueprintId, learningVoidId, revision: 1, recordRevision: 1, status: 'draft', createdAt: now, updatedAt: now,
      })
      const objectiveId = await ctx.db.insert('learnObjectives', {
        userId, blueprintRevisionId, order: 0, title: 'Velocity S4',
      })
      const studyPlanId = await ctx.db.insert('studyPlans', { userId, learningVoidId, revision: 1, createdAt: now })
      const studyPlanRevisionId = await ctx.db.insert('studyPlanRevisions', {
        userId, studyPlanId, learningVoidId, blueprintRevisionId, blueprintRecordRevision: 1,
        revision: 1, recordRevision: 1, status: 'accepted', createdAt: now,
      })
      const studySessionId = await ctx.db.insert('studySessions', {
        userId, studyPlanRevisionId, primaryObjectiveId: objectiveId, status: 'ready', revision: 1, scheduledStartAt: now,
      })
      const jobId = await ctx.db.insert('learnJobs', {
        userId, learningVoidId, blueprintRevisionId, type: 'blueprint_generation', status: 'queued',
        revision: 1, idempotencyKey: 'd1-slice4-seed-job-01', attempts: 0, createdAt: now, updatedAt: now,
      })
      const connectionId = await ctx.db.insert('calendarConnections', {
        userId, provider: 'google', accessToken: 'fixture-access', refreshToken: 'fixture-refresh',
        expiresAt: now + 3_600_000, timezone: 'UTC', status: 'connected', connectedAt: now,
      })
      const projectionId = await ctx.db.insert('calendarProjections', {
        userId, calendarConnectionId: connectionId, studySessionId, studyPlanRevisionId,
        pinnedPlanRevision: 1, pinnedSessionRevision: 1, provider: 'google', externalEventId: 'b00000000000000000001',
        status: 'projected', createdAt: now, updatedAt: now,
      })
      const proposalId = await ctx.db.insert('calendarReconciliationProposals', {
        userId, calendarConnectionId: connectionId, projectionId, kind: 'moved', status: 'open',
        expectedPlanRecordRevision: 1, expectedSessionRevision: 1, expiresAt: now + 3_600_000, createdAt: now, updatedAt: now,
      })
      return { learningVoidId, blueprintRevisionId, studyPlanRevisionId, studySessionId, jobId, connectionId, projectionId, proposalId }
    })
    const [contract] = LEARN_TEACHING_CONTRACTS
    const schedulingInput = {
      version: 'learn-v2.schedule-input.v1' as const,
      timezone: 'UTC',
      startLocalDate: '2026-12-06',
      targetLocalDate: null,
      sessionMinutes: 25,
      minRestMinutes: 10,
      availability: [{ weekday: 1, start: '09:00', end: '11:00' }],
      blackoutDates: [],
      reviewIntervalsDays: [1, 3],
    }
    const mapCandidate = {
      version: 'learn-v2.blueprint-candidate.v1' as const,
      generatorVersion: 'fixture.v1',
      milestones: [{ key: 'm-1', order: 0, title: 'M1' }],
      objectives: [{
        key: 'o-1',
        milestoneKey: 'm-1',
        order: 0,
        title: 'O1',
        capability: 'Apply O1',
        estimatedMinutes: 25,
        coverage: 'gap' as const,
        gapReason: 'Fixture',
        sourceSnapshotIds: [],
        prerequisiteObjectiveKeys: [],
      }],
    }

    type Metrics = {
      documentsRead: { used: number }
      bytesRead: { used: number }
      databaseQueries: { used: number }
      documentsWritten: { used: number }
      functionsScheduled: { used: number }
    }
    const calls: Array<{ name: string, expectedResult: unknown, maxQueries: number, run: () => Promise<{ result: unknown, metrics: Metrics }> }> = [
      {
        name: 'learnV2Teaching:configureBlueprintIntent',
        expectedResult: { status: 'unavailable' },
        maxQueries: 1,
        run: () => owner.mutation(async (ctx) => {
          const result = await ctx.runMutation(api.learnV2Teaching.configureBlueprintIntent, {
            contract, blueprintRevisionId: seeded.blueprintRevisionId, expectedBlueprintRecordRevision: 1,
            desiredOutcome: 'Learn physics', mode: 'understand', desiredDepth: 'working', sourcePolicy: 'web_only',
            targetLocalDate: null, sessionMinutes: 25, idempotencyKey: 'd1-slice4-off-01',
          })
          return { result, metrics: await ctx.meta.getTransactionMetrics() }
        }),
      },
      {
        name: 'learnV2Teaching:startBlueprintGeneration',
        expectedResult: { status: 'unavailable' },
        maxQueries: 1,
        run: () => owner.mutation(async (ctx) => {
          const result = await ctx.runMutation(api.learnV2Teaching.startBlueprintGeneration, {
            contract, learningVoidId: seeded.learningVoidId, blueprintRevisionId: seeded.blueprintRevisionId,
            expectedVoidRevision: 1, expectedBlueprintRecordRevision: 1, idempotencyKey: 'd1-slice4-off-02',
          })
          return { result, metrics: await ctx.meta.getTransactionMetrics() }
        }),
      },
      {
        name: 'learnV2Teaching:replaceDraftMap',
        expectedResult: { status: 'unavailable' },
        maxQueries: 1,
        run: () => owner.mutation(async (ctx) => {
          const result = await ctx.runMutation(api.learnV2Teaching.replaceDraftMap, {
            contract, blueprintRevisionId: seeded.blueprintRevisionId, expectedRecordRevision: 1,
            expectedVoidRevision: 1, idempotencyKey: 'd1-slice4-off-03', candidate: mapCandidate,
          })
          return { result, metrics: await ctx.meta.getTransactionMetrics() }
        }),
      },
      {
        name: 'learnV2Teaching:acceptBlueprintMap',
        expectedResult: { status: 'unavailable' },
        maxQueries: 1,
        run: () => owner.mutation(async (ctx) => {
          const result = await ctx.runMutation(api.learnV2Teaching.acceptBlueprintMap, {
            contract, blueprintRevisionId: seeded.blueprintRevisionId, expectedRecordRevision: 1,
            expectedVoidRevision: 1, idempotencyKey: 'd1-slice4-off-04',
          })
          return { result, metrics: await ctx.meta.getTransactionMetrics() }
        }),
      },
      {
        name: 'learnV2Teaching:createPlanPreview',
        expectedResult: { status: 'unavailable' },
        maxQueries: 1,
        run: () => owner.mutation(async (ctx) => {
          const result = await ctx.runMutation(api.learnV2Teaching.createPlanPreview, {
            contract, learningVoidId: seeded.learningVoidId, blueprintRevisionId: seeded.blueprintRevisionId,
            expectedVoidRevision: 1, expectedBlueprintRecordRevision: 1, idempotencyKey: 'd1-slice4-off-05', schedulingInput,
          })
          return { result, metrics: await ctx.meta.getTransactionMetrics() }
        }),
      },
      {
        name: 'learnV2Teaching:editPlanPreview',
        expectedResult: { status: 'unavailable' },
        maxQueries: 1,
        run: () => owner.mutation(async (ctx) => {
          const result = await ctx.runMutation(api.learnV2Teaching.editPlanPreview, {
            contract, studyPlanRevisionId: seeded.studyPlanRevisionId, expectedPlanRecordRevision: 1,
            expectedVoidRevision: 1, expectedBlueprintRecordRevision: 1, changeReason: 'availability_changed',
            idempotencyKey: 'd1-slice4-off-06', schedulingInput,
          })
          return { result, metrics: await ctx.meta.getTransactionMetrics() }
        }),
      },
      {
        name: 'learnV2Teaching:acceptPlanPreview',
        expectedResult: { status: 'unavailable' },
        maxQueries: 1,
        run: () => owner.mutation(async (ctx) => {
          const result = await ctx.runMutation(api.learnV2Teaching.acceptPlanPreview, {
            contract, studyPlanRevisionId: seeded.studyPlanRevisionId, expectedVoidRevision: 1,
            expectedPlanRecordRevision: 1, idempotencyKey: 'd1-slice4-off-07',
          })
          return { result, metrics: await ctx.meta.getTransactionMetrics() }
        }),
      },
      {
        name: 'learnV2Teaching:markStudySessionMissed',
        expectedResult: { status: 'unavailable' },
        maxQueries: 1,
        run: () => owner.mutation(async (ctx) => {
          const result = await ctx.runMutation(api.learnV2Teaching.markStudySessionMissed, {
            contract, studySessionId: seeded.studySessionId, expectedSessionRevision: 1, idempotencyKey: 'd1-slice4-off-08',
          })
          return { result, metrics: await ctx.meta.getTransactionMetrics() }
        }),
      },
      {
        name: 'learnV2Teaching:markExpiredSessionsMissed',
        expectedResult: { status: 'unavailable' },
        maxQueries: 1,
        run: () => owner.mutation(async (ctx) => {
          const result = await ctx.runMutation(api.learnV2Teaching.markExpiredSessionsMissed, {
            contract, learningVoidId: seeded.learningVoidId, idempotencyKey: 'd1-slice4-off-09',
          })
          return { result, metrics: await ctx.meta.getTransactionMetrics() }
        }),
      },
      {
        name: 'learnV2Teaching:reflowFutureIncomplete',
        expectedResult: { status: 'unavailable' },
        maxQueries: 1,
        run: () => owner.mutation(async (ctx) => {
          const result = await ctx.runMutation(api.learnV2Teaching.reflowFutureIncomplete, {
            contract, studyPlanRevisionId: seeded.studyPlanRevisionId, expectedPlanRecordRevision: 1,
            idempotencyKey: 'd1-slice4-off-10',
          })
          return { result, metrics: await ctx.meta.getTransactionMetrics() }
        }),
      },
      {
        name: 'learnV2Teaching:retrySessionContentGeneration',
        expectedResult: { status: 'unavailable' },
        maxQueries: 1,
        run: () => owner.mutation(async (ctx) => {
          const result = await ctx.runMutation(api.learnV2Teaching.retrySessionContentGeneration, {
            contract, studySessionId: seeded.studySessionId, expectedSessionRevision: 1, idempotencyKey: 'd1-slice4-off-11',
          })
          return { result, metrics: await ctx.meta.getTransactionMetrics() }
        }),
      },
      {
        name: 'learnV2Teaching:startStudySession',
        expectedResult: { status: 'unavailable' },
        maxQueries: 1,
        run: () => owner.mutation(async (ctx) => {
          const result = await ctx.runMutation(api.learnV2Teaching.startStudySession, {
            contract, studySessionId: seeded.studySessionId, expectedSessionRevision: 1,
            expectedContentRevision: 1, idempotencyKey: 'd1-slice4-off-12',
          })
          return { result, metrics: await ctx.meta.getTransactionMetrics() }
        }),
      },
      {
        name: 'learnV2Teaching:rejectCalendarProposal',
        expectedResult: { status: 'unavailable' },
        maxQueries: 1,
        run: () => owner.mutation(async (ctx) => {
          const result = await ctx.runMutation(api.learnV2Teaching.rejectCalendarProposal, {
            contract, proposalId: seeded.proposalId,
          })
          return { result, metrics: await ctx.meta.getTransactionMetrics() }
        }),
      },
      {
        name: 'learnV2Teaching:getBlueprintGenerationJob',
        expectedResult: { status: 'unavailable' },
        maxQueries: 1,
        run: () => owner.query(async (ctx) => {
          const result = await ctx.runQuery(api.learnV2Teaching.getBlueprintGenerationJob, { contract, jobId: seeded.jobId })
          return { result, metrics: await ctx.meta.getTransactionMetrics() }
        }),
      },
      {
        name: 'learnV2Teaching:getBlueprintMap',
        expectedResult: { status: 'unavailable' },
        maxQueries: 1,
        run: () => owner.query(async (ctx) => {
          const result = await ctx.runQuery(api.learnV2Teaching.getBlueprintMap, { contract, blueprintRevisionId: seeded.blueprintRevisionId })
          return { result, metrics: await ctx.meta.getTransactionMetrics() }
        }),
      },
      {
        name: 'learnV2Teaching:getPlanPreview',
        expectedResult: { status: 'unavailable' },
        maxQueries: 1,
        run: () => owner.query(async (ctx) => {
          const result = await ctx.runQuery(api.learnV2Teaching.getPlanPreview, { contract, studyPlanRevisionId: seeded.studyPlanRevisionId })
          return { result, metrics: await ctx.meta.getTransactionMetrics() }
        }),
      },
      {
        name: 'learnV2Teaching:getSessionContent',
        expectedResult: { status: 'unavailable' },
        maxQueries: 1,
        run: () => owner.query(async (ctx) => {
          const result = await ctx.runQuery(api.learnV2Teaching.getSessionContent, { contract, studySessionId: seeded.studySessionId })
          return { result, metrics: await ctx.meta.getTransactionMetrics() }
        }),
      },
      {
        name: 'learnV2Teaching:listCalendarProjections',
        expectedResult: { status: 'unavailable' },
        maxQueries: 0,
        run: () => owner.query(async (ctx) => {
          const result = await ctx.runQuery(api.learnV2Teaching.listCalendarProjections, { contract })
          return { result, metrics: await ctx.meta.getTransactionMetrics() }
        }),
      },
      {
        name: 'learnV2Teaching:listCalendarProposals',
        expectedResult: { status: 'unavailable' },
        maxQueries: 0,
        run: () => owner.query(async (ctx) => {
          const result = await ctx.runQuery(api.learnV2Teaching.listCalendarProposals, { contract })
          return { result, metrics: await ctx.meta.getTransactionMetrics() }
        }),
      },
      {
        name: 'learnV2Teaching:getTreatmentProjectionInput',
        expectedResult: { kind: 'teaching_unavailable' },
        maxQueries: 1,
        run: () => t.query(async (ctx) => {
          const result = await ctx.runQuery(internal.learnV2Teaching.getTreatmentProjectionInput, {
            contract, userId, studySessionId: seeded.studySessionId,
          })
          return { result, metrics: await ctx.meta.getTransactionMetrics() }
        }),
      },
      {
        name: 'learnV2Teaching:reserveTreatmentProjection',
        expectedResult: { kind: 'teaching_unavailable' },
        maxQueries: 1,
        run: () => t.mutation(async (ctx) => {
          const result = await ctx.runMutation(internal.learnV2Teaching.reserveTreatmentProjection, {
            contract, userId, studySessionId: seeded.studySessionId, externalEventId: 'b00000000000000000002',
          })
          return { result, metrics: await ctx.meta.getTransactionMetrics() }
        }),
      },
      {
        name: 'learnV2Teaching:transitionTreatmentProjection',
        expectedResult: false,
        maxQueries: 1,
        run: () => t.mutation(async (ctx) => {
          const result = await ctx.runMutation(internal.learnV2Teaching.transitionTreatmentProjection, {
            projectionId: seeded.projectionId, userId, action: 'claim', leaseToken: 'lease-off-01',
          })
          return { result, metrics: await ctx.meta.getTransactionMetrics() }
        }),
      },
      {
        name: 'learnV2Teaching:recordTreatmentExternalChange',
        expectedResult: null,
        maxQueries: 1,
        run: () => t.mutation(async (ctx) => {
          const result = await ctx.runMutation(internal.learnV2Teaching.recordTreatmentExternalChange, {
            calendarConnectionId: seeded.connectionId, externalEventId: 'b00000000000000000001', kind: 'deleted',
          })
          return { result, metrics: await ctx.meta.getTransactionMetrics() }
        }),
      },
      {
        name: 'learnV2Teaching:expireTreatmentProposal',
        expectedResult: false,
        maxQueries: 1,
        run: () => t.mutation(async (ctx) => {
          const result = await ctx.runMutation(internal.learnV2Teaching.expireTreatmentProposal, {
            userId, proposalId: seeded.proposalId,
          })
          return { result, metrics: await ctx.meta.getTransactionMetrics() }
        }),
      },
      {
        name: 'learnV2Teaching:getTreatmentSessionContentInput',
        expectedResult: null,
        maxQueries: 1,
        run: () => t.query(async (ctx) => {
          const result = await ctx.runQuery(internal.learnV2Teaching.getTreatmentSessionContentInput, {
            tokenIdentifier: userId, jobId: seeded.jobId, leaseToken: 'lease-off-01', expectedRevision: 1,
          })
          return { result, metrics: await ctx.meta.getTransactionMetrics() }
        }),
      },
      {
        name: 'learnV2Teaching:transitionTreatmentSessionContentJob',
        expectedResult: { kind: 'unavailable' },
        maxQueries: 1,
        run: () => t.mutation(async (ctx) => {
          const result = await ctx.runMutation(internal.learnV2Teaching.transitionTreatmentSessionContentJob, {
            action: 'lease', tokenIdentifier: userId, jobId: seeded.jobId, expectedRevision: 1,
          })
          return { result, metrics: await ctx.meta.getTransactionMetrics() }
        }),
      },
      {
        name: 'learnV2Teaching:recoverTreatmentSessionContentJob',
        expectedResult: { status: 'skipped' },
        maxQueries: 1,
        run: () => t.mutation(async (ctx) => {
          const result = await ctx.runMutation(internal.learnV2Teaching.recoverTreatmentSessionContentJob, {
            userId, jobId: seeded.jobId,
          })
          return { result, metrics: await ctx.meta.getTransactionMetrics() }
        }),
      },
    ]

    for (const call of calls) {
      const { result, metrics } = await call.run()
      expect(result, call.name).toEqual(call.expectedResult)
      expect(metrics.documentsRead.used, `${call.name} documentsRead`).toBe(0)
      expect(metrics.bytesRead.used, `${call.name} bytesRead`).toBe(0)
      expect(metrics.databaseQueries.used, `${call.name} databaseQueries`).toBeLessThanOrEqual(call.maxQueries)
      expect(metrics.documentsWritten.used, `${call.name} documentsWritten`).toBe(0)
      expect(metrics.functionsScheduled.used, `${call.name} functionsScheduled`).toBe(0)
    }

    const actionResult = await owner.action(api.learnV2Teaching.projectSession, {
      contract,
      studySessionId: seeded.studySessionId,
    })
    expect(actionResult).toEqual({ status: 'unavailable' })

    const contentActionResult = await t.action(internal.learnV2Teaching.executeTreatmentSessionContentGeneration, {
      tokenIdentifier: userId,
      jobId: seeded.jobId,
      expectedRevision: 1,
    })
    expect(contentActionResult).toEqual({ status: 'unavailable' })
  })

  test('executes all D1 slice 5 versioned teaching registrations fail-closed with bounded reads and zero writes when capabilities are off', { timeout: 30_000 }, async () => {
    vi.stubEnv('LEARN_V2_ENABLED', 'true')
    const t = convexTest({ schema, modules: convexModules, transactionLimits: true })
    const userId = 'https://d1-parity.example|slice5-ordinary-owner'
    const owner = t.withIdentity({ tokenIdentifier: userId, name: 'Ordinary Owner', email: 'ordinary-s5@example.com' })
    await owner.mutation(api.users.upsertUser, {})
    await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: userId, enabled: true })
    await owner.mutation(internal.learnAdaptiveAccess.setCohortEntitlement, { enabled: true })
    const seeded = await t.run(async (ctx) => {
      const now = 1_800_000_000_000
      const folderId = await ctx.db.insert('folders', { userId, name: 'Physics S5', documentCount: 0 })
      const learningVoidId = await ctx.db.insert('learningVoids', {
        userId, folderId, title: 'Kinematics S5', status: 'active', revision: 1, createdAt: now, updatedAt: now,
      })
      const blueprintId = await ctx.db.insert('learnBlueprints', { userId, learningVoidId, revision: 1, createdAt: now })
      const blueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', {
        userId, blueprintId, learningVoidId, revision: 1, recordRevision: 1, status: 'accepted', createdAt: now, updatedAt: now,
      })
      const objectiveId = await ctx.db.insert('learnObjectives', {
        userId, blueprintRevisionId, order: 0, title: 'Velocity S5',
      })
      const studyPlanId = await ctx.db.insert('studyPlans', { userId, learningVoidId, revision: 1, createdAt: now })
      const studyPlanRevisionId = await ctx.db.insert('studyPlanRevisions', {
        userId, studyPlanId, learningVoidId, blueprintRevisionId, blueprintRecordRevision: 1,
        revision: 1, recordRevision: 1, status: 'accepted', createdAt: now,
      })
      const studySessionId = await ctx.db.insert('studySessions', {
        userId, studyPlanRevisionId, primaryObjectiveId: objectiveId, status: 'in_progress', revision: 1, scheduledStartAt: now,
      })
      const sessionContentId = await ctx.db.insert('sessionContent', {
        userId, studySessionId, studyPlanRevisionId, blueprintRevisionId, objectiveId, revision: 1, status: 'published',
        createdAt: now, publishedAt: now,
      })
      const jobId = await ctx.db.insert('learnJobs', {
        userId, learningVoidId, blueprintRevisionId, studySessionId, type: 'mastery_scoring', status: 'queued',
        revision: 1, idempotencyKey: 'd1-slice5-seed-job-01', attempts: 0, createdAt: now, updatedAt: now,
      })
      const caseId = await ctx.db.insert('learnAssessmentCases', {
        userId,
        storageVersion: 'learn-v2.measurement-storage.v1',
        createdAt: now,
        caseKey: 'd1-slice5-seed-case-01',
        scenarioFingerprint: `sha256:${'1'.repeat(64)}`,
        solutionFingerprint: `sha256:${'2'.repeat(64)}`,
        identityPolicyVersion: 'learn-v2.case-identity.v1',
        usageClass: 'unknown',
      })
      const sessionContextPins = {
        kind: 'session' as const,
        studyPlanId,
        studyPlanRevisionId,
        planRevision: 1,
        planRecordRevision: 1,
        studySessionId,
        sessionRevision: 1,
        sessionContentId,
        contentRevision: 1,
        contentInputDigest: `sha256:${'b'.repeat(64)}`,
        generatorVersion: 'learn-v2.session-content.v1',
      }
      const sessionAssessmentPins = {
        kind: 'session_application' as const,
        caseId,
        promptDigest: `sha256:${'c'.repeat(64)}`,
        rubricVersion: 'learn-v2.assessment.v1',
        rubricDigest: `sha256:${'3'.repeat(64)}`,
        supportManifestDigest: `sha256:${'4'.repeat(64)}`,
      }
      const deterministicScoringBinding = {
        kind: 'deterministic' as const,
        engineVersion: 'learn-v2.det.v1',
        thresholdVersion: 'learn-v2.mastery-threshold.v1',
        thresholdPercent: 80 as const,
        transitionVersion: 'learn-v2.mastery-transition.v1' as const,
      }
      const opportunityId = await ctx.db.insert('learnAssessmentOpportunities', {
        userId,
        storageVersion: 'learn-v2.measurement-storage.v1',
        createdAt: now,
        scopeKind: 'v2',
        learningVoidId,
        blueprintRevisionId,
        objectiveId,
        blueprintRecordRevision: 1,
        assessmentContractVersion: 'learn-v2.assessment.v1',
        assessmentContractDigest: `sha256:${'a'.repeat(64)}`,
        depth: 'working',
        contextPins: sessionContextPins,
        evidenceStatus: 'available',
        delayedCheckId: 'd1-slice5-seed-opp-01',
        purpose: { kind: 'independent_application' },
        assessmentPins: sessionAssessmentPins,
        scoringBinding: deterministicScoringBinding,
        phase: 'ready',
        revision: 1,
        eligibilityPolicyVersion: 'learn-v2.eligibility.v1',
        operationalEligibility: 'eligible',
        openAt: now,
        closeAt: now + 3_600_000,
        checkSequence: 0,
        originalSlot: false,
      })
      const deliveryGrantId = await ctx.db.insert('learnAssessmentExposures', {
        userId,
        storageVersion: 'learn-v2.measurement-storage.v1',
        createdAt: now,
        learningVoidId,
        blueprintRevisionId,
        objectiveId,
        studySessionId,
        assessmentOpportunityId: opportunityId,
        purpose: 'practice',
        status: 'granted',
        projectionDigest: `sha256:${'d'.repeat(64)}`,
        deliveryReceiptHash: `sha256:${'e'.repeat(64)}`,
        serverTime: now,
        policyVersion: 'learn-v2.assessment-disclosure.v1',
        provenanceVersion: 'learn-v2.assessment-delivery.today.v1',
      })
      const responseSlotId = await ctx.db.insert('learnResponseSlots', {
        userId,
        storageVersion: 'learn-v2.measurement-storage.v1',
        createdAt: now,
        scopeKind: 'v2',
        learningVoidId,
        blueprintRevisionId,
        objectiveId,
        blueprintRecordRevision: 1,
        assessmentContractVersion: 'learn-v2.assessment.v1',
        assessmentContractDigest: `sha256:${'a'.repeat(64)}`,
        depth: 'working',
        contextPins: sessionContextPins,
        evidenceStatus: 'available',
        slotKey: 'd1-slice5-seed-slot-01',
        blockId: 'practice-1',
        promptDigest: `sha256:${'7'.repeat(64)}`,
        promptRevision: 1,
        responseFormatVersion: 'learn-v2.response-format.v1',
        deliveryExposureId: deliveryGrantId,
        stage: 'practice',
        revision: 1,
        status: 'open',
        confidenceRequested: false,
      })
      const receiptId = await ctx.db.insert('learnResponseCommandReceipts', {
        userId,
        storageVersion: 'learn-v2.measurement-storage.v1',
        createdAt: now,
        learningVoidId,
        idempotencyKeyHash: `sha256:${'5'.repeat(64)}`,
        requestDigest: `sha256:${'6'.repeat(64)}`,
        commandVersion: 'learn-v2.responses.v1',
        target: { assessmentOpportunityId: opportunityId },
        result: { kind: 'rejected', reasonCode: 'unavailable' },
        expiresAt: now + 3_600_000,
      })
      const submissionId = await ctx.db.insert('learnResponses', {
        userId,
        storageVersion: 'learn-v2.measurement-storage.v1',
        createdAt: now,
        scopeKind: 'v2',
        learningVoidId,
        blueprintRevisionId,
        objectiveId,
        blueprintRecordRevision: 1,
        assessmentContractVersion: 'learn-v2.assessment.v1',
        assessmentContractDigest: `sha256:${'a'.repeat(64)}`,
        depth: 'working',
        contextPins: sessionContextPins,
        evidenceStatus: 'available',
        assessmentOpportunityId: opportunityId,
        assessmentPins: sessionAssessmentPins,
        scoringBinding: deterministicScoringBinding,
        deliveryGrantId,
        receiptId,
        acceptedAt: now,
        payloadDigest: `sha256:${'f'.repeat(64)}`,
        responseContractVersion: 'learn-v2.responses.v1',
        responseContextVersion: 'learn-v2.response-context.v1',
        flow: 'today',
        measurementContext: { status: 'not_enrolled' },
        disclosurePolicyVersion: 'learn-v2.assessment-disclosure.v1',
        assistanceSnapshot: {
          policyVersion: 'learn-v2.assistance.v1',
          state: 'unassisted',
          substantiveHintUsedAt: null,
          answerRevealedAt: null,
          assistanceRevision: 0,
          priorExposure: 'prospectively_unexposed',
          outsideHelp: 'not_reported',
          pasteObserved: 'unknown',
          focusLossObserved: 'unknown',
          instrumentationVersion: 'learn-v2.instrumentation.v1',
          instrumentationProvenance: 'server_default',
        },
        validitySnapshot: {
          policyVersion: 'learn-v2.validity.v1',
          status: 'valid',
          measurementEligible: false,
          masteryEligible: true,
          exclusionReasons: [],
        },
        bodyAvailability: 'available',
        currentEligibility: 'eligible',
      })
      const workId = await ctx.db.insert('learnMeasurementDueWork', {
        storageVersion: 'learn-v2.measurement-storage.v1',
        userId,
        learningVoidId,
        key: 'd1-slice5-seed-due-01',
        kind: 'plan_pin_release',
        state: 'maintenance',
        duringRollback: true,
        dueAt: now,
        nextAttemptAt: now,
        createdAt: now,
        updatedAt: now,
        generation: 0,
        attempts: 0,
      })
      return { learningVoidId, blueprintRevisionId, objectiveId, studySessionId, jobId, opportunityId, responseSlotId, submissionId, workId }
    })
    const [contract] = LEARN_TEACHING_CONTRACTS

    type Metrics = {
      documentsRead: { used: number }
      bytesRead: { used: number }
      databaseQueries: { used: number }
      documentsWritten: { used: number }
      functionsScheduled: { used: number }
    }
    const calls: Array<{ name: string, expectedResult: unknown, maxQueries: number, run: () => Promise<{ result: unknown, metrics: Metrics }> }> = [
      {
        name: 'learnV2Teaching:recordAssistanceUse',
        expectedResult: { status: 'unavailable' },
        maxQueries: 1,
        run: () => owner.mutation(async (ctx) => {
          const result = await ctx.runMutation(api.learnV2Teaching.recordAssistanceUse, {
            contract, studySessionId: seeded.studySessionId, expectedSessionRevision: 1,
            kind: 'substantive_hint',
          })
          return { result, metrics: await ctx.meta.getTransactionMetrics() }
        }),
      },
      {
        name: 'learnV2Teaching:recordAssistanceUseTeachingSubtransaction',
        expectedResult: { status: 'unavailable' },
        maxQueries: 1,
        run: () => t.mutation(async (ctx) => {
          const result = await ctx.runMutation(internal.learnV2Teaching.recordAssistanceUseTeachingSubtransaction, {
            contract, studySessionId: seeded.studySessionId, expectedSessionRevision: 1,
            kind: 'substantive_hint',
          })
          return { result, metrics: await ctx.meta.getTransactionMetrics() }
        }),
      },
      {
        name: 'learnV2Teaching:completeCalibration',
        expectedResult: { status: 'unavailable' },
        maxQueries: 1,
        run: () => owner.mutation(async (ctx) => {
          const result = await ctx.runMutation(api.learnV2Teaching.completeCalibration, {
            contract, blueprintRevisionId: seeded.blueprintRevisionId, expectedVoidRevision: 1,
            expectedBlueprintRecordRevision: 1, idempotencyKey: 'd1-slice5-off-02',
          })
          return { result, metrics: await ctx.meta.getTransactionMetrics() }
        }),
      },
      {
        name: 'learnV2Teaching:enrollMeasurementProspect',
        expectedResult: { status: 'unavailable' },
        maxQueries: 1,
        run: () => owner.mutation(async (ctx) => {
          const result = await ctx.runMutation(api.learnV2Teaching.enrollMeasurementProspect, {
            contract, target: { kind: 'session', studySessionId: seeded.studySessionId },
          })
          return { result, metrics: await ctx.meta.getTransactionMetrics() }
        }),
      },
      {
        name: 'learnV2Teaching:grantAssessmentDelivery',
        expectedResult: { status: 'unavailable' },
        maxQueries: 1,
        run: () => owner.mutation(async (ctx) => {
          const result = await ctx.runMutation(api.learnV2Teaching.grantAssessmentDelivery, {
            contract, version: 'learn-v2.public-api.v1', assessmentOpportunityId: seeded.opportunityId,
            expectedRevision: 1, idempotencyKey: 'd1-slice5-off-03', flow: 'today',
          })
          return { result, metrics: await ctx.meta.getTransactionMetrics() }
        }),
      },
      {
        name: 'learnV2Teaching:getAssessment',
        expectedResult: { status: 'unavailable' },
        maxQueries: 1,
        run: () => owner.query(async (ctx) => {
          const result = await ctx.runQuery(api.learnV2Teaching.getAssessment, {
            contract, version: 'learn-v2.public-api.v1', assessmentOpportunityId: seeded.opportunityId, flow: 'today',
          })
          return { result, metrics: await ctx.meta.getTransactionMetrics() }
        }),
      },
      {
        name: 'learnV2Teaching:getAssessmentState',
        expectedResult: { status: 'unavailable' },
        maxQueries: 1,
        run: () => owner.query(async (ctx) => {
          const result = await ctx.runQuery(api.learnV2Teaching.getAssessmentState, {
            contract, version: 'learn-v2.public-api.v1', assessmentOpportunityId: seeded.opportunityId, flow: 'today',
          })
          return { result, metrics: await ctx.meta.getTransactionMetrics() }
        }),
      },
      {
        name: 'learnV2Teaching:acceptResponse',
        expectedResult: { status: 'unavailable' },
        maxQueries: 1,
        run: () => owner.mutation(async (ctx) => {
          const result = await ctx.runMutation(api.learnV2Teaching.acceptResponse, {
            contract,
            submission: {
              version: 'learn-v2.responses.v1',
              idempotencyKey: 'd1-slice5-off-04',
              response: {
                target: { responseSlotId: seeded.responseSlotId },
                expectedRevision: 1,
                payload: { kind: 'text', text: 'Gravity attracts masses.' },
              },
            },
          })
          return { result, metrics: await ctx.meta.getTransactionMetrics() }
        }),
      },
      {
        name: 'learnV2Teaching:getResponseState',
        expectedResult: { status: 'unavailable' },
        maxQueries: 1,
        run: () => owner.query(async (ctx) => {
          const result = await ctx.runQuery(api.learnV2Teaching.getResponseState, {
            contract, target: { assessmentOpportunityId: seeded.opportunityId },
          })
          return { result, metrics: await ctx.meta.getTransactionMetrics() }
        }),
      },
      {
        name: 'learnV2Teaching:terminalizeResponse',
        expectedResult: { status: 'unavailable' },
        maxQueries: 1,
        run: () => owner.mutation(async (ctx) => {
          const result = await ctx.runMutation(api.learnV2Teaching.terminalizeResponse, {
            contract, version: 'learn-v2.public-api.v1', target: { responseSlotId: seeded.responseSlotId },
            expectedRevision: 1, reason: 'abandoned', idempotencyKey: 'd1-slice5-off-05',
          })
          return { result, metrics: await ctx.meta.getTransactionMetrics() }
        }),
      },
      {
        name: 'learnV2Teaching:acceptMasterySubmission',
        expectedResult: { status: 'unavailable' },
        maxQueries: 1,
        run: () => owner.mutation(async (ctx) => {
          const result = await ctx.runMutation(api.learnV2Teaching.acceptMasterySubmission, {
            contract,
            submission: {
              version: 'learn-v2.responses.v1',
              idempotencyKey: 'd1-slice5-off-06',
              response: {
                target: { assessmentOpportunityId: seeded.opportunityId },
                expectedRevision: 1,
                payload: { kind: 'text', text: 'Gravity attracts masses.' },
              },
            },
          })
          return { result, metrics: await ctx.meta.getTransactionMetrics() }
        }),
      },
      {
        name: 'learnV2Teaching:beginTreatmentMasteryScoring',
        expectedResult: { kind: 'unavailable' },
        maxQueries: 1,
        run: () => t.mutation(async (ctx) => {
          const result = await ctx.runMutation(internal.learnV2Teaching.beginTreatmentMasteryScoring, {
            contract, tokenIdentifier: userId, studySessionId: seeded.studySessionId,
            expectedSessionRevision: 1, expectedContentRevision: 1, expectedPlanRecordRevision: 1,
            expectedBlueprintRecordRevision: 1, response: 'Gravity attracts masses.', confidence: 3,
            idempotencyKey: 'd1-slice5-off-07',
          })
          return { result, metrics: await ctx.meta.getTransactionMetrics() }
        }),
      },
      {
        name: 'learnV2Teaching:getTreatmentMasteryScoringInput',
        expectedResult: { kind: 'unavailable' },
        maxQueries: 1,
        run: () => t.query(async (ctx) => {
          const result = await ctx.runQuery(internal.learnV2Teaching.getTreatmentMasteryScoringInput, {
            tokenIdentifier: userId, jobId: seeded.jobId, leaseToken: 'lease-off-01',
            studySessionId: seeded.studySessionId, expectedSessionRevision: 1, expectedContentRevision: 1,
            expectedPlanRecordRevision: 1, expectedBlueprintRecordRevision: 1,
            response: 'Gravity attracts masses.', confidence: 3, idempotencyKey: 'd1-slice5-off-08',
          })
          return { result, metrics: await ctx.meta.getTransactionMetrics() }
        }),
      },
      {
        name: 'learnV2Teaching:transitionTreatmentMasteryScoringJob',
        expectedResult: { kind: 'unavailable' },
        maxQueries: 1,
        run: () => t.mutation(async (ctx) => {
          const result = await ctx.runMutation(internal.learnV2Teaching.transitionTreatmentMasteryScoringJob, {
            action: 'authorize', tokenIdentifier: userId, jobId: seeded.jobId,
            leaseToken: 'lease-off-01', stage: 'provider_dispatch',
          })
          return { result, metrics: await ctx.meta.getTransactionMetrics() }
        }),
      },
      {
        name: 'learnV2Teaching:recordTreatmentMasteryAttempt',
        expectedResult: { kind: 'unavailable' },
        maxQueries: 1,
        run: () => t.mutation(async (ctx) => {
          const result = await ctx.runMutation(internal.learnV2Teaching.recordTreatmentMasteryAttempt, {
            tokenIdentifier: userId, studySessionId: seeded.studySessionId,
            expectedSessionRevision: 1, expectedContentRevision: 1, expectedPlanRecordRevision: 1,
            expectedBlueprintRecordRevision: 1, response: 'Gravity attracts masses.', confidence: 3,
            idempotencyKey: 'd1-slice5-off-09',
            scorerVerdict: { scorerVersion: 'learn-v2.mastery-scorer.v1', criterionResults: [{ key: 'accuracy', awarded: true }], misconceptionTags: [], verifierVersions: [] },
            scoringJobId: seeded.jobId, scoringLeaseToken: 'lease-off-01',
            scoredSourceSnapshotIds: [], scoredContentRevisionPins: [],
          })
          return { result, metrics: await ctx.meta.getTransactionMetrics() }
        }),
      },
      {
        name: 'learnV2Teaching:recoverTreatmentMasteryScoringJob',
        expectedResult: { status: 'skipped' },
        maxQueries: 1,
        run: () => t.mutation(async (ctx) => {
          const result = await ctx.runMutation(internal.learnV2Teaching.recoverTreatmentMasteryScoringJob, {
            userId, jobId: seeded.jobId,
          })
          return { result, metrics: await ctx.meta.getTransactionMetrics() }
        }),
      },
      {
        name: 'learnV2Teaching:transitionTreatmentCalibrationScoring',
        expectedResult: { kind: 'unavailable' },
        maxQueries: 1,
        run: () => t.mutation(async (ctx) => {
          const result = await ctx.runMutation(internal.learnV2Teaching.transitionTreatmentCalibrationScoring, {
            action: 'reserve', contract, tokenIdentifier: userId,
            blueprintRevisionId: seeded.blueprintRevisionId, objectiveId: seeded.objectiveId,
            expectedVoidRevision: 1, expectedBlueprintRecordRevision: 1,
            response: 'Velocity is displacement over time.', confidence: 3, idempotencyKey: 'd1-slice5-off-10',
          })
          return { result, metrics: await ctx.meta.getTransactionMetrics() }
        }),
      },
      {
        name: 'learnV2Teaching:getTreatmentCalibrationScoringInput',
        expectedResult: { kind: 'unavailable' },
        maxQueries: 1,
        run: () => t.query(async (ctx) => {
          const result = await ctx.runQuery(internal.learnV2Teaching.getTreatmentCalibrationScoringInput, {
            tokenIdentifier: userId, jobId: seeded.jobId, leaseToken: 'lease-off-01',
            blueprintRevisionId: seeded.blueprintRevisionId, objectiveId: seeded.objectiveId,
            response: 'Velocity is displacement over time.',
          })
          return { result, metrics: await ctx.meta.getTransactionMetrics() }
        }),
      },
      {
        name: 'learnV2Teaching:transitionTreatmentSealedMasteryScoring',
        expectedResult: { kind: 'unavailable' },
        maxQueries: 1,
        run: () => t.mutation(async (ctx) => {
          const result = await ctx.runMutation(internal.learnV2Teaching.transitionTreatmentSealedMasteryScoring, {
            action: 'begin', tokenIdentifier: userId, submissionId: seeded.submissionId,
          })
          return { result, metrics: await ctx.meta.getTransactionMetrics() }
        }),
      },
      {
        name: 'learnV2Teaching:getTreatmentSealedMasteryScoringInput',
        expectedResult: { kind: 'unavailable' },
        maxQueries: 1,
        run: () => t.query(async (ctx) => {
          const result = await ctx.runQuery(internal.learnV2Teaching.getTreatmentSealedMasteryScoringInput, {
            tokenIdentifier: userId, submissionId: seeded.submissionId,
          })
          return { result, metrics: await ctx.meta.getTransactionMetrics() }
        }),
      },
      {
        name: 'learnV2Teaching:getTreatmentMasterySubmissionScoringState',
        expectedResult: { kind: 'unavailable' },
        maxQueries: 1,
        run: () => t.query(async (ctx) => {
          const result = await ctx.runQuery(internal.learnV2Teaching.getTreatmentMasterySubmissionScoringState, {
            tokenIdentifier: userId, submissionId: seeded.submissionId,
          })
          return { result, metrics: await ctx.meta.getTransactionMetrics() }
        }),
      },
      {
        name: 'learnV2Teaching:recoverTreatmentDueWork',
        expectedResult: { status: 'skipped' },
        maxQueries: 1,
        run: () => t.mutation(async (ctx) => {
          const result = await ctx.runMutation(internal.learnV2Teaching.recoverTreatmentDueWork, {
            userId, workId: seeded.workId,
          })
          return { result, metrics: await ctx.meta.getTransactionMetrics() }
        }),
      },
      {
        name: 'learnV2Teaching:openIndependentApplication',
        expectedResult: { status: 'unavailable' },
        maxQueries: 1,
        run: () => owner.mutation(async (ctx) => {
          const result = await ctx.runMutation(api.learnV2Teaching.openIndependentApplication, {
            contract,
            version: 'learn-v2.open-independent-application.v1',
            idempotencyKey: 'd1-slice5-off-open-app-01',
            studySessionId: seeded.studySessionId,
            expectedSessionRevision: 1,
            expectedContentRevision: 1,
            teachingEpisodeId: 'ep-off-01',
            candidateCaseRef: 'srv_case_off_01',
            flow: 'today',
          })
          return { result, metrics: await ctx.meta.getTransactionMetrics() }
        }),
      },
      {
        name: 'learnV2Teaching:deliverOpportunityAssistance',
        expectedResult: { status: 'unavailable' },
        maxQueries: 1,
        run: () => owner.mutation(async (ctx) => {
          const result = await ctx.runMutation(api.learnV2Teaching.deliverOpportunityAssistance, {
            contract,
            version: 'learn-v2.assistance-delivery.v1',
            idempotencyKey: 'd1-slice5-off-opp-assist-01',
            studySessionId: seeded.studySessionId,
            expectedSessionRevision: 1,
            assessmentOpportunityId: seeded.opportunityId,
            supportKind: 'progressive_hint',
            flow: 'today',
          })
          return { result, metrics: await ctx.meta.getTransactionMetrics() }
        }),
      },
      {
        name: 'learnV2Teaching:getIndependentApplicationPrompt',
        expectedResult: { status: 'unavailable' },
        maxQueries: 1,
        run: () => owner.query(async (ctx) => {
          const result = await ctx.runQuery(api.learnV2Teaching.getIndependentApplicationPrompt, {
            contract,
            studySessionId: seeded.studySessionId,
            assessmentOpportunityId: seeded.opportunityId,
            flow: 'today',
          })
          return { result, metrics: await ctx.meta.getTransactionMetrics() }
        }),
      },
      {
        name: 'learnV2Teaching:terminalizeOpportunityAuthority',
        expectedResult: { status: 'unavailable' },
        maxQueries: 1,
        run: () => owner.mutation(async (ctx) => {
          const result = await ctx.runMutation(api.learnV2Teaching.terminalizeOpportunityAuthority, {
            contract,
            assessmentOpportunityId: seeded.opportunityId,
            expectedRevision: 1,
            disposition: 'cancelled',
            reasonCode: 'off_check',
            idempotencyKey: 'd1-slice5-off-term-opp-01',
            flow: 'today',
          })
          return { result, metrics: await ctx.meta.getTransactionMetrics() }
        }),
      },
      {
        name: 'learnV2Teaching:deliverFormativeFeedback',
        expectedResult: { status: 'unavailable' },
        maxQueries: 1,
        run: () => owner.mutation(async (ctx) => {
          const result = await ctx.runMutation(api.learnV2Teaching.deliverFormativeFeedback, {
            contract,
            version: 'learn-v2.formative-feedback.v1',
            idempotencyKey: 'd1-slice5-off-formative-fb-01',
            responseSlotId: seeded.responseSlotId,
            expectedSlotRevision: 1,
            flow: 'today',
          })
          return { result, metrics: await ctx.meta.getTransactionMetrics() }
        }),
      },
      {
        name: 'learnV2Teaching:getFormativeFeedback',
        expectedResult: { status: 'unavailable' },
        maxQueries: 1,
        run: () => owner.query(async (ctx) => {
          const result = await ctx.runQuery(api.learnV2Teaching.getFormativeFeedback, {
            contract,
            version: 'learn-v2.formative-feedback.v1',
            responseSlotId: seeded.responseSlotId,
            flow: 'today',
          })
          return { result, metrics: await ctx.meta.getTransactionMetrics() }
        }),
      },
      {
        name: 'learnV2Teaching:getFormativeStageState',
        expectedResult: { status: 'unavailable' },
        maxQueries: 1,
        run: () => owner.query(async (ctx) => {
          const result = await ctx.runQuery(api.learnV2Teaching.getFormativeStageState, {
            contract,
            version: 'learn-v2.formative-practice.v1',
            studySessionId: seeded.studySessionId,
            flow: 'today',
          })
          return { result, metrics: await ctx.meta.getTransactionMetrics() }
        }),
      },
    ]

    for (const call of calls) {
      const { result, metrics } = await call.run()
      expect(result, call.name).toEqual(call.expectedResult)
      expect(metrics.documentsRead.used, `${call.name} documentsRead`).toBe(0)
      expect(metrics.bytesRead.used, `${call.name} bytesRead`).toBe(0)
      expect(metrics.databaseQueries.used, `${call.name} databaseQueries`).toBeLessThanOrEqual(call.maxQueries)
      expect(metrics.documentsWritten.used, `${call.name} documentsWritten`).toBe(0)
      expect(metrics.functionsScheduled.used, `${call.name} functionsScheduled`).toBe(0)
    }

    const masteryActionResult = await owner.action(api.learnV2Teaching.submitMasteryAttempt, {
      contract, studySessionId: seeded.studySessionId, expectedSessionRevision: 1,
      expectedContentRevision: 1, expectedPlanRecordRevision: 1, expectedBlueprintRecordRevision: 1,
      response: 'Gravity attracts masses.', confidence: 3, idempotencyKey: 'd1-slice5-off-action-01',
    })
    expect(masteryActionResult).toEqual({ status: 'unavailable' })

    const calibrationActionResult = await owner.action(api.learnV2Teaching.submitCalibrationAttempt, {
      contract, blueprintRevisionId: seeded.blueprintRevisionId,
      objectiveId: seeded.objectiveId, expectedVoidRevision: 1, expectedBlueprintRecordRevision: 1,
      response: 'Velocity is displacement over time.', confidence: 3, idempotencyKey: 'd1-slice5-off-action-02',
    })
    expect(calibrationActionResult).toEqual({ status: 'unavailable' })

    const sealedActionResult = await owner.action(api.learnV2Teaching.scoreMasterySubmission, {
      contract, version: 'learn-v2.public-api.v1', submissionId: seeded.submissionId, idempotencyKey: 'd1-slice5-off-action-03',
    })
    expect(sealedActionResult).toEqual({ status: 'unavailable' })
  })

  test('executes all D1 slice 6 versioned teaching registrations fail-closed with bounded reads and zero writes when capabilities are off', async () => {
    vi.stubEnv('LEARN_V2_ENABLED', 'true')
    const t = convexTest({ schema, modules: convexModules, transactionLimits: true })
    const userId = 'https://d1-parity.example|slice6-ordinary-owner'
    const owner = t.withIdentity({ tokenIdentifier: userId, name: 'Ordinary Owner', email: 'ordinary6@example.com' })
    await owner.mutation(api.users.upsertUser, {})
    await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: userId, enabled: true })
    const seeded = await t.run(async (ctx) => {
      const now = 1_800_000_000_000
      const digest = `sha256:${'6'.repeat(64)}`
      const folderId = await ctx.db.insert('folders', { userId, name: 'Physics S6', documentCount: 0 })
      const learningVoidId = await ctx.db.insert('learningVoids', {
        userId, folderId, title: 'Kinematics S6', status: 'active', revision: 1, createdAt: now, updatedAt: now,
      })
      const blueprintId = await ctx.db.insert('learnBlueprints', { userId, learningVoidId, revision: 1, createdAt: now })
      const blueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', {
        userId, blueprintId, learningVoidId, revision: 1, recordRevision: 1, status: 'accepted', createdAt: now, updatedAt: now,
      })
      const objectiveId = await ctx.db.insert('learnObjectives', {
        userId, blueprintRevisionId, order: 0, title: 'Velocity S6',
      })
      const caseId = await ctx.db.insert('learnAssessmentCases', {
        userId, storageVersion: 'learn-v2.measurement-storage.v1', createdAt: now,
        caseKey: 'slice6-off-case', usageClass: 'unknown',
        identityPolicyVersion: 'learn-v2.case-identity.v1', scenarioFingerprint: digest, solutionFingerprint: digest,
      })
      const exposureId = await ctx.db.insert('learnAssessmentExposures', {
        userId, storageVersion: 'learn-v2.measurement-storage.v1', createdAt: now,
        learningVoidId, blueprintRevisionId, objectiveId, purpose: 'practice', status: 'granted',
        projectionDigest: digest, deliveryReceiptHash: digest, serverTime: now,
        policyVersion: 'learn-v2.post-seal-publication.v1', provenanceVersion: 'learn-v2.post-seal-publication.v1',
      })
      const responseSlotId = await ctx.db.insert('learnResponseSlots', {
        userId, storageVersion: 'learn-v2.measurement-storage.v1', createdAt: now,
        scopeKind: 'v2', learningVoidId, blueprintRevisionId, objectiveId,
        blueprintRecordRevision: 1, assessmentContractVersion: 'learn-v2.assessment.v1',
        assessmentContractDigest: digest, depth: 'working', contextPins: { kind: 'calibration' },
        stage: 'practice', slotKey: 'post-seal:s6-off', blockId: 'block-1', promptDigest: digest, promptRevision: 1,
        responseFormatVersion: 'learn-v2.text-response.v1', confidenceRequested: false,
        deliveryExposureId: exposureId, revision: 1, status: 'open', evidenceStatus: 'available',
      })
      const opportunityId = await ctx.db.insert('learnAssessmentOpportunities', {
        userId, storageVersion: 'learn-v2.measurement-storage.v1', createdAt: now,
        scopeKind: 'v2', learningVoidId, blueprintRevisionId, objectiveId,
        blueprintRecordRevision: 1, assessmentContractVersion: 'learn-v2.assessment.v1',
        assessmentContractDigest: digest, depth: 'working', contextPins: { kind: 'calibration', origin: 'today' },
        delayedCheckId: 's6-off-check-1', checkSequence: 1,
        purpose: { kind: 'calibration' },
        assessmentPins: {
          kind: 'calibration', caseId, promptDigest: digest,
          assessmentContractVersion: 'learn-v2.assessment.v1', assessmentContractDigest: digest, supportManifestDigest: digest,
        },
        scoringBinding: {
          kind: 'deterministic', engineVersion: 'learn-v2.det.v1', thresholdVersion: 'learn-v2.threshold.v1',
          thresholdPercent: 80, transitionVersion: 'learn-v2.mastery-transition.v1',
        },
        phase: 'scored_fail', revision: 2, operationalEligibility: 'eligible',
        eligibilityPolicyVersion: 'learn-v2.eligibility.v1', openAt: now - 1000, closeAt: now + 60_000,
        originalSlot: true, evidenceStatus: 'available',
      })
      const receiptId = await ctx.db.insert('learnResponseCommandReceipts', {
        userId, storageVersion: 'learn-v2.measurement-storage.v1', createdAt: now, learningVoidId,
        idempotencyKeyHash: digest, requestDigest: digest, commandVersion: 'learn-v2.responses.v1',
        target: { assessmentOpportunityId: opportunityId },
        result: { kind: 'rejected', reasonCode: 'fixture' }, expiresAt: now + 60_000,
      })
      const submissionId = await ctx.db.insert('learnResponses', {
        userId, storageVersion: 'learn-v2.measurement-storage.v1', createdAt: now,
        scopeKind: 'v2', learningVoidId, blueprintRevisionId, objectiveId,
        blueprintRecordRevision: 1, assessmentContractVersion: 'learn-v2.assessment.v1',
        assessmentContractDigest: digest, depth: 'working', contextPins: { kind: 'calibration', origin: 'today' },
        assessmentOpportunityId: opportunityId, deliveryGrantId: exposureId, receiptId,
        assessmentPins: {
          kind: 'calibration', caseId, promptDigest: digest,
          assessmentContractVersion: 'learn-v2.assessment.v1', assessmentContractDigest: digest, supportManifestDigest: digest,
        },
        scoringBinding: {
          kind: 'deterministic', engineVersion: 'learn-v2.det.v1', thresholdVersion: 'learn-v2.threshold.v1',
          thresholdPercent: 80, transitionVersion: 'learn-v2.mastery-transition.v1',
        },
        responseContractVersion: 'learn-v2.responses.v1', responseContextVersion: 'learn-v2.response-context.v1',
        flow: 'today', measurementContext: { status: 'not_enrolled' },
        disclosurePolicyVersion: 'learn-v2.disclosure.v1', acceptedAt: now, payloadDigest: digest,
        assistanceSnapshot: {
          policyVersion: 'learn-v2.assistance.v1', state: 'unassisted', assistanceRevision: 0,
          substantiveHintUsedAt: null, answerRevealedAt: null, priorExposure: 'unknown', outsideHelp: 'unknown',
          pasteObserved: 'unknown', focusLossObserved: 'unknown', instrumentationVersion: 'learn-v2.inst.v1',
          instrumentationProvenance: 'missing_instrumentation.v1',
        },
        validitySnapshot: {
          policyVersion: 'learn-v2.validity.v1', status: 'valid', measurementEligible: false, masteryEligible: true,
          exclusionReasons: [],
        },
        bodyAvailability: 'available', currentEligibility: 'eligible', evidenceStatus: 'available',
      })
      return { learningVoidId, opportunityId, responseSlotId, submissionId }
    })
    const [contract] = LEARN_TEACHING_CONTRACTS
    const postSealReference = { version: 'learn-v2.post-seal-teaching.v1' as const, assessmentOpportunityId: seeded.opportunityId }

    type Metrics = {
      documentsRead: { used: number }
      bytesRead: { used: number }
      databaseQueries: { used: number }
      documentsWritten: { used: number }
      functionsScheduled: { used: number }
    }
    const calls: Array<{ name: string, expectedResult: unknown, maxQueries: number, run: () => Promise<{ result: unknown, metrics: Metrics }> }> = [
      {
        name: 'learnV2Teaching:getPostSealTeaching',
        expectedResult: { status: 'unavailable' },
        maxQueries: 1,
        run: () => owner.query(async (ctx) => {
          const result = await ctx.runQuery(api.learnV2Teaching.getPostSealTeaching, { contract, ...postSealReference })
          return { result, metrics: await ctx.meta.getTransactionMetrics() }
        }),
      },
      {
        name: 'learnV2Teaching:getPostSealCitationSource',
        expectedResult: { status: 'unavailable' },
        maxQueries: 1,
        run: () => owner.query(async (ctx) => {
          const result = await ctx.runQuery(api.learnV2Teaching.getPostSealCitationSource, {
            contract, postSealReference, sourceRef: 'source_off_01',
          })
          return { result, metrics: await ctx.meta.getTransactionMetrics() }
        }),
      },
      {
        name: 'learnV2Teaching:publishPostSealFeedback',
        expectedResult: { status: 'unavailable' },
        maxQueries: 1,
        run: () => owner.mutation(async (ctx) => {
          const result = await ctx.runMutation(api.learnV2Teaching.publishPostSealFeedback, { contract, ...postSealReference })
          return { result, metrics: await ctx.meta.getTransactionMetrics() }
        }),
      },
      {
        name: 'learnV2Teaching:openPostSealPractice',
        expectedResult: { status: 'unavailable' },
        maxQueries: 1,
        run: () => owner.mutation(async (ctx) => {
          const result = await ctx.runMutation(api.learnV2Teaching.openPostSealPractice, { contract, ...postSealReference })
          return { result, metrics: await ctx.meta.getTransactionMetrics() }
        }),
      },
      {
        name: 'learnV2Teaching:authorizePostSealPractice',
        expectedResult: { status: 'unavailable' },
        maxQueries: 1,
        run: () => owner.mutation(async (ctx) => {
          const result = await ctx.runMutation(api.learnV2Teaching.authorizePostSealPractice, {
            contract, ...postSealReference, target: { responseSlotId: seeded.responseSlotId },
            expectedRevision: 1, kind: 'hint', idempotencyKey: 'd1-slice6-off-practice-help-01',
          })
          return { result, metrics: await ctx.meta.getTransactionMetrics() }
        }),
      },
      {
        name: 'learnV2Teaching:authorizeAssistance',
        expectedResult: { status: 'unavailable' },
        maxQueries: 1,
        run: () => owner.mutation(async (ctx) => {
          const result = await ctx.runMutation(api.learnV2Teaching.authorizeAssistance, {
            contract, version: 'learn-v2.public-api.v1', assessmentOpportunityId: seeded.opportunityId,
            kind: 'hint', idempotencyKey: 'd1-slice6-off-assist-01',
          })
          return { result, metrics: await ctx.meta.getTransactionMetrics() }
        }),
      },
      {
        name: 'learnV2Teaching:admitHelp',
        expectedResult: { status: 'unavailable' },
        maxQueries: 1,
        run: () => owner.mutation(async (ctx) => {
          const result = await ctx.runMutation(api.learnV2Teaching.admitHelp, {
            contract, version: 'learn-v2.help-admission.v1', kind: 'chat',
            scope: { references: [{ kind: 'learning_void', id: seeded.learningVoidId }] },
            idempotencyKey: 'd1-slice6-off-admit-help-01',
          })
          return { result, metrics: await ctx.meta.getTransactionMetrics() }
        }),
      },
      {
        name: 'learnV2Teaching:deliverHelp',
        expectedResult: { status: 'unavailable' },
        maxQueries: 1,
        run: () => owner.mutation(async (ctx) => {
          const result = await ctx.runMutation(api.learnV2Teaching.deliverHelp, {
            contract, version: 'learn-v2.help-admission.v1', kind: 'chat',
            scope: { references: [{ kind: 'learning_void', id: seeded.learningVoidId }] },
            idempotencyKey: 'd1-slice6-off-deliver-help-01',
          })
          return { result, metrics: await ctx.meta.getTransactionMetrics() }
        }),
      },
      {
        name: 'learnV2Teaching:publishTreatmentPostSealTeaching',
        expectedResult: { kind: 'unavailable' },
        maxQueries: 1,
        run: () => t.mutation(async (ctx) => {
          const result = await ctx.runMutation(internal.learnV2Teaching.publishTreatmentPostSealTeaching, {
            tokenIdentifier: userId, submissionId: seeded.submissionId,
          })
          return { result, metrics: await ctx.meta.getTransactionMetrics() }
        }),
      },
    ]

    for (const call of calls) {
      const { result, metrics } = await call.run()
      expect(result, call.name).toEqual(call.expectedResult)
      expect(metrics.documentsRead.used, `${call.name} documentsRead`).toBe(0)
      expect(metrics.bytesRead.used, `${call.name} bytesRead`).toBe(0)
      expect(metrics.databaseQueries.used, `${call.name} databaseQueries`).toBeLessThanOrEqual(call.maxQueries)
      expect(metrics.documentsWritten.used, `${call.name} documentsWritten`).toBe(0)
      expect(metrics.functionsScheduled.used, `${call.name} functionsScheduled`).toBe(0)
    }
  })

  test('carries forward the pinned Slice 1 D1 parent golden manifest and keeps all 26 planned D1 fields withheld', () => {
    const manifestPath = resolve(root, 'tests/fixtures/c4-off-parity/d1-dev-ccb22935.json')
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
      parent: string
      comparisonCount: number
      C4: { fixture: string, sha256: string }
      C5: { fixture: string, sha256: string }
    }
    expect(manifest.parent).toBe('ccb229351e00f5d15605f494d46cf18abb1df1a1')
    expect(manifest.comparisonCount).toBeGreaterThan(0)
    for (const group of [manifest.C4, manifest.C5]) {
      const bytes = readFileSync(resolve(root, 'tests/fixtures/c4-off-parity', group.fixture))
      expect(createHash('sha256').update(bytes).digest('hex')).toBe(group.sha256)
    }

    expect(Object.keys(LEARN_TEACHING_FIELD_CLASSIFICATION)).toHaveLength(26)
    for (const entry of Object.values(LEARN_TEACHING_FIELD_CLASSIFICATION)) {
      expect(entry.export).toBe('withheld')
    }
  })

  test('ZIP personal export (/api/export/me) produces identical user metadata and withholds membership for baseline and treatment accounts', async () => {
    vi.stubEnv('CONVEX_URL', 'http://127.0.0.1:9')
    vi.stubGlobal('defineEventHandler', (fn: (...args: never[]) => unknown) => fn)
    vi.stubGlobal('createError', (opts: { statusCode: number, statusMessage?: string, message?: string }) =>
      Object.assign(new Error(opts.statusMessage || opts.message || 'error'), { statusCode: opts.statusCode }),
    )
    vi.stubGlobal('setResponseHeader', vi.fn())
    vi.stubGlobal('sendStream', async (_event: unknown, stream: ReadableStream<Uint8Array>) => {
      const reader = stream.getReader()
      const chunks: Uint8Array[] = []
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        if (value) chunks.push(value)
      }
      const total = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0)
      const out = new Uint8Array(total)
      let offset = 0
      for (const chunk of chunks) {
        out.set(chunk, offset)
        offset += chunk.byteLength
      }
      return out
    })

    const { default: exportHandler } = await import('./export/me.get')
    const userIdentity = {
      tokenIdentifier: 'https://d1-parity.example|zip-owner',
      name: 'Zip Learner',
      email: 'zip@example.com',
    }

    const manifests: Record<string, { userId: string, user: Record<string, unknown> | null }> = {}
    for (const mode of ['unbound', 'baseline', 'treatment'] as const) {
      const t = convexTest({ schema, modules: convexModules, transactionLimits: true })
      const owner = t.withIdentity(userIdentity)
      await owner.mutation(api.users.upsertUser, {})
      const epochId = `zip.${mode}.epoch.v1`
      const digest = `sha256:${(mode === 'baseline' ? '3' : '4').repeat(64)}`
      const executionRef = {
        version: LEARN_TEACHING_EXECUTION_REF_VERSION,
        kind: 'treatment' as const,
        epochId,
        digest,
      }
      if (mode !== 'unbound') {
        await t.run(async (ctx) => {
          const user = (await ctx.db
            .query('users')
            .withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userIdentity.tokenIdentifier))
            .unique())!
          await ctx.db.patch(user._id, {
            learnTeachingMembership: {
              version: LEARN_TEACHING_MEMBERSHIP_VERSION,
              arm: mode,
              epochId,
              digest,
              boundAt: 1_800_000_000_000,
            },
          })
          if (mode === 'treatment') {
            const now = 1_800_000_000_000
            const folderId = await ctx.db.insert('folders', { userId: userIdentity.tokenIdentifier, name: 'Export', documentCount: 0 })
            const learningVoidId = await ctx.db.insert('learningVoids', {
              userId: userIdentity.tokenIdentifier,
              folderId,
              title: 'Stamped Void',
              status: 'draft',
              revision: 1,
              teachingExecutionRef: executionRef,
              createdAt: now,
              updatedAt: now,
            })
            const blueprintId = await ctx.db.insert('learnBlueprints', {
              userId: userIdentity.tokenIdentifier,
              learningVoidId,
              revision: 1,
              createdAt: now,
            })
            const blueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', {
              userId: userIdentity.tokenIdentifier,
              blueprintId,
              learningVoidId,
              revision: 1,
              recordRevision: 1,
              status: 'draft',
              teachingExecutionRef: executionRef,
              createdAt: now,
              updatedAt: now,
            })
            await ctx.db.insert('learnLifecycleReceipts', {
              userId: userIdentity.tokenIdentifier,
              learningVoidId,
              idempotencyKey: 'zip-stamped-receipt',
              command: 'createLearningVoid',
              requestFingerprint: 'fp',
              revision: 1,
              status: 'draft',
              blueprintRevisionId,
              teachingExecutionRef: executionRef,
              createdAt: now,
            })
            const threadId = await ctx.db.insert('learningThreads', {
              userId: userIdentity.tokenIdentifier,
              authorityKind: 'standalone',
              originalNeed: 'Stamped thread',
              outcome: 'Stamped thread',
              outcomeProvenance: 'need_fallback',
              intent: 'understand',
              availableTime: '15',
              sourceScope: { kind: 'none' },
              evidenceState: 'none',
              lifecycle: 'draft',
              revision: 1,
              teachingExecutionRef: executionRef,
              createdAt: now,
              updatedAt: now,
            })
            await ctx.db.insert('learningThreadActivities', {
              userId: userIdentity.tokenIdentifier,
              threadId,
              activityId: 'zip-stamped-activity',
              boundaryOrdinal: 1,
              planRevision: 1,
              activityClass: 'non_factual',
              status: 'eligible',
              planVersion: 'learn-adaptive.activity-plan.v1',
              replayVersion: 'learn-adaptive.activity-replay.v1',
              contractVersion: 'learn-adaptive.activity-contract.v1',
              rendererVersion: 'learn-adaptive.renderer.v1',
              validationVersion: 'learn-adaptive.primitive-validation.v1',
              sequenceValidationVersion: 'learn-adaptive.primitive-sequence-validation.v1',
              fallbackVersion: 'learn-adaptive.text-card-fallback.v1',
              intent: 'understand',
              objectiveId: null,
              purpose: 'Check export withholding',
              reasonCode: 'standalone_diagnostic',
              primitivePlan: [],
              requiredAction: { kind: 'continue', label: 'Continue' },
              evaluationContract: {
                version: 'learn-adaptive.evaluation.v1',
                kind: 'acknowledgement',
                responseFormat: 'none',
                passingScorePercent: null,
              },
              fallback: {
                version: 'learn-adaptive.text-card-fallback.v1',
                kind: 'text_card',
                testId: 'learn-activity-fallback',
                title: 'Fallback',
                body: '',
                primaryAction: { type: 'continue_safe', label: 'Continue' },
              },
              accessibilityMetadata: {
                heading: 'Check',
                instructions: 'Continue',
                focusTargetTestId: 'learn-activity-fallback',
                liveRegionMode: 'polite',
              },
              learningVoidId: null,
              blueprintRevisionId: null,
              sessionContentId: null,
              evidenceReferences: [],
              generationInputs: {
                sessionContentRevision: null,
                sessionContentInputDigest: null,
                generatorVersion: null,
              },
              decisionInputs: {
                intentRevision: 1,
                routerVersion: 'learn-adaptive.preparing-diagnostic.v1',
                availableTime: '15',
                sourceState: 'none',
                sourceInputs: [],
                priorActivityId: null,
                priorAttemptId: null,
                priorOutcome: null,
                assistance: 'none',
                confidence: null,
              },
              replacesActivityId: null,
              canonicalInputSnapshot: '{}',
              inputDigest: `sha256:${'c'.repeat(64)}`,
              teachingExecutionRef: executionRef,
              createdAt: now,
              updatedAt: now,
            })
            await ctx.db.insert('learnActivityCommandReceipts', {
              userId: userIdentity.tokenIdentifier,
              threadId,
              idempotencyKeyHash: 'sha256:' + 'a'.repeat(64),
              requestFingerprint: 'sha256:' + 'b'.repeat(64),
              commandName: 'createThreadDraft',
              targetRevision: 1,
              resultKind: 'ok',
              resultReference: null,
              errorReference: null,
              teachingExecutionRef: executionRef,
              createdAt: now,
              resultExpiresAt: now + 86_400_000,
              redactionStatus: 'pending',
            })
            // All 7 Slice 4 tables stamped with teachingExecutionRef (including learnSessionStates).
            const objectiveId = await ctx.db.insert('learnObjectives', {
              userId: userIdentity.tokenIdentifier,
              blueprintRevisionId,
              order: 0,
              title: 'Stamped Objective',
            })
            const studyPlanId = await ctx.db.insert('studyPlans', {
              userId: userIdentity.tokenIdentifier,
              learningVoidId,
              revision: 1,
              teachingExecutionRef: executionRef,
              createdAt: now,
            })
            const studyPlanRevisionId = await ctx.db.insert('studyPlanRevisions', {
              userId: userIdentity.tokenIdentifier,
              studyPlanId,
              learningVoidId,
              blueprintRevisionId,
              blueprintRecordRevision: 1,
              revision: 1,
              recordRevision: 1,
              status: 'accepted',
              teachingExecutionRef: executionRef,
              createdAt: now,
            })
            const studySessionId = await ctx.db.insert('studySessions', {
              userId: userIdentity.tokenIdentifier,
              studyPlanRevisionId,
              primaryObjectiveId: objectiveId,
              status: 'ready',
              revision: 2,
              scheduledStartAt: now,
              hasCompactState: true,
              teachingExecutionRef: executionRef,
            })
            await ctx.db.insert('learnSessionStates', {
              userId: userIdentity.tokenIdentifier,
              sessionId: studySessionId,
              sessionCreatedAt: now,
              fixed: false,
              studyPlanRevisionId,
              primaryObjectiveId: objectiveId,
              status: 'ready',
              revision: 2,
              scheduledStartAt: now,
              teachingExecutionRef: executionRef,
            })
            await ctx.db.insert('sessionContent', {
              userId: userIdentity.tokenIdentifier,
              studySessionId,
              studyPlanRevisionId,
              blueprintRevisionId,
              objectiveId,
              revision: 1,
              status: 'published',
              teachingExecutionRef: executionRef,
              createdAt: now,
              publishedAt: now,
            })
            await ctx.db.insert('learnPlanCommandReceipts', {
              userId: userIdentity.tokenIdentifier,
              learningVoidId,
              idempotencyKey: 'zip-stamped-plan-receipt',
              command: 'createPlanPreview',
              requestFingerprint: 'fp-plan',
              response: '{}',
              teachingExecutionRef: executionRef,
              createdAt: now,
            })
            await ctx.db.insert('learnJobs', {
              userId: userIdentity.tokenIdentifier,
              learningVoidId,
              blueprintRevisionId,
              studyPlanRevisionId,
              studySessionId,
              type: 'session_content_generation',
              status: 'succeeded',
              revision: 2,
              idempotencyKey: 'zip-stamped-job',
              attempts: 1,
              teachingExecutionRef: executionRef,
              createdAt: now,
              updatedAt: now,
            })
            // All Slice 5 & Slice 6 tables stamped with teachingExecutionRef (completing 26/26 withheld fields).
            const pinId = await ctx.db.insert('learnPlanWorkPins', {
              userId: userIdentity.tokenIdentifier,
              learningVoidId,
              studyPlanId,
              studyPlanRevisionId,
              planRevision: 1,
              planRecordRevision: 1,
              studySessionId,
              releaseDeadline: now + 86_400_000,
              teachingExecutionRef: executionRef,
            })
            await ctx.db.insert('learnMeasurementDueWork', {
              userId: userIdentity.tokenIdentifier,
              storageVersion: 'learn-v2.measurement-storage.v1',
              learningVoidId,
              key: `plan-pin-release:${pinId}`,
              kind: 'plan_pin_release',
              state: 'maintenance',
              workPlanPinId: pinId,
              duringRollback: true,
              dueAt: now + 86_400_000,
              nextAttemptAt: now + 60_000,
              createdAt: now,
              updatedAt: now,
              generation: 0,
              attempts: 0,
              teachingExecutionRef: executionRef,
            })
            const checkDigest = `sha256:${'d'.repeat(64)}`
            const checkCaseId = await ctx.db.insert('learnAssessmentCases', {
              userId: userIdentity.tokenIdentifier,
              storageVersion: 'learn-v2.measurement-storage.v1',
              createdAt: now,
              caseKey: 'zip-check-case',
              usageClass: 'unknown',
              identityPolicyVersion: 'learn-v2.case-identity.v1',
              scenarioFingerprint: checkDigest,
              solutionFingerprint: checkDigest,
            })
            const practiceCaseId = await ctx.db.insert('learnAssessmentCases', {
              userId: userIdentity.tokenIdentifier,
              storageVersion: 'learn-v2.measurement-storage.v1',
              createdAt: now,
              caseKey: 'zip-practice-case',
              usageClass: 'unknown',
              identityPolicyVersion: 'learn-v2.case-identity.v1',
              scenarioFingerprint: `sha256:${'e'.repeat(64)}`,
              solutionFingerprint: `sha256:${'f'.repeat(64)}`,
            })
            const deliveryExposureId = await ctx.db.insert('learnAssessmentExposures', {
              userId: userIdentity.tokenIdentifier,
              storageVersion: 'learn-v2.measurement-storage.v1',
              createdAt: now,
              learningVoidId,
              blueprintRevisionId,
              objectiveId,
              purpose: 'practice',
              status: 'granted',
              projectionDigest: checkDigest,
              deliveryReceiptHash: checkDigest,
              serverTime: now,
              policyVersion: 'learn-v2.post-seal-publication.v1',
              provenanceVersion: 'learn-v2.post-seal-publication.v1',
              teachingExecutionRef: executionRef,
            })
            const responseSlotId = await ctx.db.insert('learnResponseSlots', {
              userId: userIdentity.tokenIdentifier,
              storageVersion: 'learn-v2.measurement-storage.v1',
              createdAt: now,
              scopeKind: 'v2',
              learningVoidId,
              blueprintRevisionId,
              objectiveId,
              blueprintRecordRevision: 1,
              assessmentContractVersion: 'learn-v2.assessment.v1',
              assessmentContractDigest: checkDigest,
              depth: 'working',
              contextPins: { kind: 'calibration' },
              stage: 'practice',
              slotKey: 'post-seal:zip-stamped',
              blockId: 'block-1',
              promptDigest: checkDigest,
              promptRevision: 1,
              responseFormatVersion: 'learn-v2.text-response.v1',
              confidenceRequested: false,
              deliveryExposureId,
              revision: 1,
              status: 'open',
              evidenceStatus: 'available',
              teachingExecutionRef: executionRef,
            })
            const opportunityId = await ctx.db.insert('learnAssessmentOpportunities', {
              userId: userIdentity.tokenIdentifier,
              storageVersion: 'learn-v2.measurement-storage.v1',
              createdAt: now,
              scopeKind: 'v2',
              learningVoidId,
              blueprintRevisionId,
              objectiveId,
              blueprintRecordRevision: 1,
              assessmentContractVersion: 'learn-v2.assessment.v1',
              assessmentContractDigest: checkDigest,
              depth: 'working',
              contextPins: { kind: 'calibration', origin: 'today' },
              delayedCheckId: 'zip-check-1',
              checkSequence: 1,
              purpose: { kind: 'calibration' },
              assessmentPins: {
                kind: 'calibration',
                caseId: checkCaseId,
                promptDigest: checkDigest,
                assessmentContractVersion: 'learn-v2.assessment.v1',
                assessmentContractDigest: checkDigest,
                supportManifestDigest: checkDigest,
              },
              scoringBinding: {
                kind: 'deterministic',
                engineVersion: 'learn-v2.det.v1',
                thresholdVersion: 'learn-v2.threshold.v1',
                thresholdPercent: 80,
                transitionVersion: 'learn-v2.mastery-transition.v1',
              },
              phase: 'scored_fail',
              revision: 2,
              operationalEligibility: 'eligible',
              eligibilityPolicyVersion: 'learn-v2.eligibility.v1',
              openAt: now - 1000,
              closeAt: now + 60_000,
              originalSlot: true,
              evidenceStatus: 'available',
              teachingExecutionRef: executionRef,
            })
            const receiptId = await ctx.db.insert('learnResponseCommandReceipts', {
              userId: userIdentity.tokenIdentifier,
              storageVersion: 'learn-v2.measurement-storage.v1',
              createdAt: now,
              learningVoidId,
              idempotencyKeyHash: checkDigest,
              requestDigest: checkDigest,
              commandVersion: 'learn-v2.responses.v1',
              target: { assessmentOpportunityId: opportunityId },
              result: { kind: 'rejected', reasonCode: 'fixture' },
              expiresAt: now + 60_000,
              teachingExecutionRef: executionRef,
            })
            const submissionId = await ctx.db.insert('learnResponses', {
              userId: userIdentity.tokenIdentifier,
              storageVersion: 'learn-v2.measurement-storage.v1',
              createdAt: now,
              scopeKind: 'v2',
              learningVoidId,
              blueprintRevisionId,
              objectiveId,
              blueprintRecordRevision: 1,
              assessmentContractVersion: 'learn-v2.assessment.v1',
              assessmentContractDigest: checkDigest,
              depth: 'working',
              contextPins: { kind: 'calibration', origin: 'today' },
              assessmentOpportunityId: opportunityId,
              deliveryGrantId: deliveryExposureId,
              receiptId,
              assessmentPins: {
                kind: 'calibration',
                caseId: checkCaseId,
                promptDigest: checkDigest,
                assessmentContractVersion: 'learn-v2.assessment.v1',
                assessmentContractDigest: checkDigest,
                supportManifestDigest: checkDigest,
              },
              scoringBinding: {
                kind: 'deterministic',
                engineVersion: 'learn-v2.det.v1',
                thresholdVersion: 'learn-v2.threshold.v1',
                thresholdPercent: 80,
                transitionVersion: 'learn-v2.mastery-transition.v1',
              },
              responseContractVersion: 'learn-v2.responses.v1',
              responseContextVersion: 'learn-v2.response-context.v1',
              flow: 'today',
              measurementContext: { status: 'not_enrolled' },
              disclosurePolicyVersion: 'learn-v2.disclosure.v1',
              acceptedAt: now,
              payloadDigest: checkDigest,
              assistanceSnapshot: {
                policyVersion: 'learn-v2.assistance.v1',
                state: 'unassisted',
                assistanceRevision: 0,
                substantiveHintUsedAt: null,
                answerRevealedAt: null,
                priorExposure: 'unknown',
                outsideHelp: 'unknown',
                pasteObserved: 'unknown',
                focusLossObserved: 'unknown',
                instrumentationVersion: 'learn-v2.inst.v1',
                instrumentationProvenance: 'missing_instrumentation.v1',
              },
              validitySnapshot: {
                policyVersion: 'learn-v2.validity.v1',
                status: 'valid',
                measurementEligible: false,
                masteryEligible: true,
                exclusionReasons: [],
              },
              bodyAvailability: 'available',
              currentEligibility: 'eligible',
              evidenceStatus: 'available',
              teachingExecutionRef: executionRef,
            })
            await ctx.db.patch(receiptId, {
              result: { kind: 'accepted', submissionId, acceptedAt: now },
              expiresAt: undefined,
            })
            const attemptId = await ctx.db.insert('masteryAttempts', {
              userId: userIdentity.tokenIdentifier,
              objectiveId,
              blueprintRevisionId,
              studySessionId,
              studyPlanRevisionId,
              submissionId,
              assessmentOpportunityId: opportunityId,
              kind: 'calibration',
              attemptedAt: now,
              attemptLocalDate: '2026-12-06',
              attemptTimezone: 'UTC',
              serverScorePercent: 60,
              confidence: 3,
              usedHint: false,
              usedReveal: false,
              result: 'fail',
              masteryStateBefore: 'unseen',
              masteryStateAfter: 'learning',
              masteryTransitionVersion: 'learn-v2.mastery-transition.v1',
              masteryRecordRevision: 1,
              rubricVersion: 'learn-v2.assessment.v1',
              idempotencyKey: 'zip-stamped-attempt',
              teachingExecutionRef: executionRef,
            })
            const scoreJobId = await ctx.db.insert('learnJobs', {
              userId: userIdentity.tokenIdentifier,
              learningVoidId,
              blueprintRevisionId,
              type: 'mastery_scoring',
              status: 'succeeded',
              revision: 2,
              idempotencyKey: 'zip-stamped-score-job',
              attempts: 1,
              teachingExecutionRef: executionRef,
              createdAt: now,
              updatedAt: now,
            })
            await ctx.db.insert('learnScoringExecutions', {
              userId: userIdentity.tokenIdentifier,
              storageVersion: 'learn-v2.measurement-storage.v1',
              createdAt: now,
              learningVoidId,
              blueprintRevisionId,
              objectiveId,
              blueprintRecordRevision: 1,
              assessmentContractVersion: 'learn-v2.assessment.v1',
              assessmentContractDigest: checkDigest,
              depth: 'working',
              submissionId,
              assessmentOpportunityId: opportunityId,
              jobId: scoreJobId,
              dispatchOrdinal: 1,
              leaseIdentityHash: checkDigest,
              dispatchedAt: now,
              scoringBinding: {
                kind: 'deterministic',
                engineVersion: 'learn-v2.det.v1',
                thresholdVersion: 'learn-v2.threshold.v1',
                thresholdPercent: 80,
                transitionVersion: 'learn-v2.mastery-transition.v1',
              },
              assessmentPins: {
                kind: 'calibration',
                caseId: checkCaseId,
                promptDigest: checkDigest,
                assessmentContractVersion: 'learn-v2.assessment.v1',
                assessmentContractDigest: checkDigest,
                supportManifestDigest: checkDigest,
              },
              frozenConfiguration: { digest: checkDigest, snapshot: '{}' },
              requestDigest: checkDigest,
              requestBytes: 2,
              transportSettingsDigest: checkDigest,
              responseDigest: checkDigest,
              outcome: 'validated',
              observedIdentity: { status: 'deterministic', engineVersion: 'learn-v2.det.v1' },
              usage: null,
              integrityResult: 'ok',
              committedAt: now,
              authoritativeAttemptId: attemptId,
              evidenceStatus: 'available',
              teachingExecutionRef: executionRef,
            })
            await ctx.db.insert('learnPostSealTeachingSources', {
              userId: userIdentity.tokenIdentifier,
              storageVersion: 'learn-v2.measurement-storage.v1',
              postSealStorageVersion: 'learn-v2.post-seal-storage.v1',
              createdAt: now,
              learningVoidId,
              assessmentOpportunityId: opportunityId,
              submissionId,
              attemptId,
              sourceDependencyCount: 0,
              evidenceStatus: 'available',
              content: { status: 'pending' },
              teachingExecutionRef: executionRef,
            })
            const pub = {
              policyVersion: 'learn-v2.post-seal-publication.v1',
              payloadDigest: checkDigest,
              sourceManifestDigest: checkDigest,
              validationDigest: checkDigest,
              publishedAt: now,
            }
            const practiceBindingId = await ctx.db.insert('learnPostSealPracticeBindings', {
              userId: userIdentity.tokenIdentifier,
              storageVersion: 'learn-v2.measurement-storage.v1',
              postSealStorageVersion: 'learn-v2.post-seal-storage.v1',
              createdAt: now,
              learningVoidId,
              assessmentOpportunityId: opportunityId,
              submissionId,
              responseSlotId,
              checkCaseId,
              practiceCaseId,
              caseRelation: 'separate_case',
              reservedCase: 'no',
              identityPolicyVersion: 'learn-v2.case-identity.v1',
              caseValidationDigest: checkDigest,
              catalogRevision: 1,
              sourceDependencyCount: 1,
              evidenceStatus: 'available',
              content: { status: 'available', payload: { tier: 'T0', prompt: 'Separate practice prompt' }, publication: pub },
              teachingExecutionRef: executionRef,
            })
            await ctx.db.insert('learnPostSealHelpReceipts', {
              userId: userIdentity.tokenIdentifier,
              storageVersion: 'learn-v2.measurement-storage.v1',
              postSealStorageVersion: 'learn-v2.post-seal-storage.v1',
              createdAt: now,
              learningVoidId,
              assessmentOpportunityId: opportunityId,
              submissionId,
              practiceBindingId,
              responseSlotId,
              expectedRevision: 1,
              kind: 'hint',
              commandVersion: 'learn-v2.post-seal-teaching.v1',
              fingerprintVersion: 'learn-v2.practice-help-fingerprint.v1',
              idempotencyKeyHash: checkDigest,
              requestDigest: checkDigest,
              authorizationId: deliveryExposureId,
              deliveredAt: now,
              assistanceSequence: 1,
              sourceDependencyCount: 1,
              evidenceStatus: 'available',
              content: { status: 'available', payload: { kind: 'hint', tier: 'T0', text: 'Separate hint' }, publication: pub },
              teachingExecutionRef: executionRef,
            })
          }
        })
      }

      zipMock.owner = owner
      const bytes = await (exportHandler as (event: unknown) => Promise<Uint8Array>)({
        context: { convexToken: 'fixture-token' },
      })
      const entries = unzipSync(bytes)
      const manifestText = strFromU8(entries['manifest.json']!)
      const parsedManifest = JSON.parse(manifestText) as { userId: string, user: Record<string, unknown> | null }
      manifests[mode] = { userId: parsedManifest.userId, user: parsedManifest.user }

      const allArchiveText = Object.values(entries).map(file => strFromU8(file)).join('\n')
      for (const withheld of ['learnTeachingMembership', 'teachingExecutionRef', LEARN_TEACHING_MEMBERSHIP_VERSION, LEARN_TEACHING_EXECUTION_REF_VERSION, epochId, digest]) {
        expect(allArchiveText, `${mode} ZIP must withhold ${withheld}`).not.toContain(withheld)
      }
    }

    expect(manifests.baseline).toEqual(manifests.unbound)
    expect(manifests.treatment).toEqual(manifests.unbound)
    expect(manifests.treatment).toEqual({
      userId: userIdentity.tokenIdentifier,
      user: { name: userIdentity.name, email: userIdentity.email },
    })
  }, 30_000)
})
