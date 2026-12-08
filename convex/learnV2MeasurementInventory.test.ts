/// <reference types="vite/client" />
import type { FunctionReturnType } from 'convex/server'
import { convexTest } from 'convex-test'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { internal } from './_generated/api'
import type { Id } from './_generated/dataModel'
import type { MutationCtx } from './_generated/server'
import * as inventoryModule from './learnV2MeasurementInventory'
import {
  findDisallowedInventoryKeys,
  INVENTORY_FIELD_ALLOWLISTS,
  INVENTORY_LIMITS,
  inventoryCandidateRef,
  LEARN_MEASUREMENT_INVENTORY_VERSION,
  mergeScorerAndReportInventoryPages,
  projectDeploymentConfiguration,
  type ScorerAndReportInventoryPage,
} from './lib/learnV2MeasurementInventoryAllowlist'
import type { LearnMeasurementProtocol } from './lib/learnV2MeasurementAssignment'
import type { LearnReportApproval } from './lib/learnV2MeasurementReportAccess'
import { createLearnScorerRegistry, sealLearnScorerConfiguration } from './lib/learnV2ScorerConfig'
import { LEARN_MEASUREMENT_CAPABILITIES } from '../shared/learn-v2-measurement-storage-manifest'
import { LEARN_V2_MEASUREMENT_REPORT_SOURCE_VERSION } from '../shared/learn-v2-measurement-report'
import schema from './schema'
import { seedMeasurementStorage, seedSeparationProof, STORAGE_CANARIES } from '../tests/fixtures/learn-v2-measurement-storage'

const modules = import.meta.glob('./**/*.ts')

const BASE_TIME = 1_800_000_000_000

const CANARIES = {
  ...STORAGE_CANARIES,
  promptExtra: 'CANARY_ITEM_PROMPT_SECRET_DO_NOT_LEAK',
  declaredStimulus: 'CANARY_DECLARED_STIMULUS_DO_NOT_LEAK',
  privateScoringKey: 'CANARY_PRIVATE_SCORING_KEY_DO_NOT_LEAK',
  rubricCriteria: 'CANARY_RUBRIC_CRITERIA_DO_NOT_LEAK',
  referenceSolution: 'CANARY_REFERENCE_SOLUTION_DO_NOT_LEAK',
  derivation: 'CANARY_DERIVATION_PROSE_DO_NOT_LEAK',
  equivalenceOperation: 'CANARY_EQUIVALENCE_OPERATION_DO_NOT_LEAK',
  equivalenceCoverage: 'CANARY_EQUIVALENCE_COVERAGE_DO_NOT_LEAK',
  equivalenceTransfer: 'CANARY_EQUIVALENCE_TRANSFER_DO_NOT_LEAK',
  equivalenceRationale: 'CANARY_EQUIVALENCE_RATIONALE_DO_NOT_LEAK',
  equivalenceDifficulty: 'CANARY_EQUIVALENCE_DIFFICULTY_DO_NOT_LEAK',
  learnerAnswer: 'CANARY_LEARNER_ANSWER_PROSE_DO_NOT_LEAK',
  scorerSnapshotRaw: 'CANARY_SCORER_SNAPSHOT_RAW_DO_NOT_LEAK',
  verdictCriterion: 'CANARY_VERDICT_CRITERION_KEY_DO_NOT_LEAK',
  verdictMisconception: 'CANARY_VERDICT_MISCONCEPTION_DO_NOT_LEAK',
  sourceExcerpt: 'CANARY_SOURCE_EXCERPT_DO_NOT_LEAK',
  sourceFilename: 'CANARY_SOURCE_FILENAME_DO_NOT_LEAK.pdf',
  privateLocator: 'CANARY_PRIVATE_LOCATOR_DO_NOT_LEAK',
  userName: 'CANARY_USER_NAME_DO_NOT_LEAK',
  userEmail: 'canary-email-do-not-leak@example.com',
  userAvatar: 'https://cdn.example/CANARY_AVATAR_DO_NOT_LEAK.png',
  rawPrincipal: 'https://auth.example|CANARY_RAW_PRINCIPAL_ID',
  reportCursorKey: 'CANARY_REPORT_CURSOR_KEY_DO_NOT_LEAK',
  bootstrapSeed: 'CANARY_BOOTSTRAP_SEED_DO_NOT_LEAK',
  deletionLastError: 'CANARY_DELETION_ERROR_DO_NOT_LEAK',
  openrouterSecret: 'canary-openrouter-value-do-not-leak',
  cfAccountIdSecret: 'CANARY_CF_ACCOUNT_ID_DO_NOT_LEAK',
  cfGatewayIdSecret: 'CANARY_CF_GATEWAY_ID_DO_NOT_LEAK',
  betterAuthSecret: 'CANARY_BETTER_AUTH_SECRET_DO_NOT_LEAK',
  fallbackAuthSecret: 'CANARY_FALLBACK_AUTH_SECRET_DO_NOT_LEAK',
  approvalViewerPrincipal: 'https://auth.example|CANARY_APPROVAL_VIEWER_PRINCIPAL',
  approvalOwnerPrincipal: 'https://auth.example|CANARY_APPROVAL_OWNER_PRINCIPAL',
} as const

function assertPayloadFree(result: unknown, label: string) {
  expect(findDisallowedInventoryKeys(result), `${label}: disallowed keys`).toEqual([])
  const serialized = JSON.stringify(result)
  for (const [canaryName, canaryValue] of Object.entries(CANARIES)) {
    expect(serialized, `${label}: leaked canary ${canaryName}`).not.toContain(canaryValue)
  }
}

async function seedRichCandidateWithCanaries(ctx: Pick<MutationCtx, 'db'>, userId: string, now = BASE_TIME) {
  const f = await seedMeasurementStorage(ctx, userId)
  await ctx.db.insert('users', {
    tokenIdentifier: userId,
    name: CANARIES.userName,
    email: CANARIES.userEmail,
    avatarUrl: CANARIES.userAvatar,
    learnV2Entitlement: { enabled: true, updatedAt: now },
    learnAdaptiveExperienceEntitlement: { enabled: false, updatedAt: now },
  })
  await ctx.db.patch(f.documentId, { filename: CANARIES.sourceFilename })
  await ctx.db.patch(f.sourceExcerptId, {
    excerpt: CANARIES.sourceExcerpt,
    privateLocator: CANARIES.privateLocator,
  })
  await ctx.db.patch(f.rows.learnMeasurementFamilies, {
    equivalenceDescriptor: {
      operation: CANARIES.equivalenceOperation,
      contentCoverage: CANARIES.equivalenceCoverage,
      transferDemand: CANARIES.equivalenceTransfer,
      responseModality: 'text',
      scoreScale: 'percent_0_100',
      criteriaDigest: `sha256:${'1'.repeat(64)}`,
      thresholdVersion: 'threshold.v1',
      rationale: CANARIES.equivalenceRationale,
      difficultyPrior: CANARIES.equivalenceDifficulty,
    },
  })
  await ctx.db.patch(f.rows.learnMeasurementItems, {
    prompt: CANARIES.promptExtra,
    declaredStimulus: CANARIES.declaredStimulus,
  })
  await ctx.db.patch(f.rows.learnMeasurementScoringSpecs, {
    payload: {
      kind: 'bounded_rubric',
      keyInsufficientReason: CANARIES.rubricCriteria,
      criteria: [{ key: CANARIES.privateScoringKey, description: CANARIES.rubricCriteria, weightPercent: 100 }],
    },
    referenceSolution: CANARIES.referenceSolution,
    derivation: CANARIES.derivation,
  })
  await ctx.db.patch(f.rows.learnResponseBodies, {
    payload: { kind: 'text', text: CANARIES.learnerAnswer },
  })
  await ctx.db.patch(f.rows.learnScoringExecutions, {
    frozenConfiguration: {
      digest: f.scoringBinding.configurationDigest,
      snapshot: JSON.stringify({
        requestedModel: 'fixture-model',
        secretNote: CANARIES.scorerSnapshotRaw,
        components: { requestSettingsDigest: `sha256:${'2'.repeat(64)}` },
      }),
    },
    verdict: {
      criterionResults: [{ key: CANARIES.verdictCriterion, awarded: true }],
      misconceptionTags: [CANARIES.verdictMisconception],
      scorePercent: 100,
      verdictDigest: `sha256:${'3'.repeat(64)}`,
      responseDigest: 'answer-hash',
    },
    outcome: 'validated',
  })
  await ctx.db.patch(f.rows.learnMeasurementReportRuns, {
    bootstrapSeed: CANARIES.bootstrapSeed,
    cursor: JSON.stringify({
      version: 'learn-v2.report-build.v2',
      requestKeys: [CANARIES.reportCursorKey],
      syntheticEvidence: false,
    }),
  })
  await ctx.db.insert('accountDeletionJobs', {
    userId,
    status: 'active',
    phase: 'learnV2',
    startedAt: now,
    updatedAt: now,
    lastError: CANARIES.deletionLastError,
  })
  return f
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('learnV2MeasurementInventory security, allowlist, and internal-only guarantees', () => {
  test('registers exclusively internalQuery functions (never public, never mutation/action)', () => {
    const exported = Object.entries(inventoryModule)
    expect(exported.map(([name]) => name).sort()).toEqual([
      'inventoryCandidateReadiness',
      'inventoryDeploymentConfiguration',
      'inventoryMeasurementFamilies',
      'inventoryScorerAndReportRuns',
    ])
    for (const [name, fn] of exported) {
      expect(typeof fn, name).toBe('function')
      expect(Reflect.get(fn as object, 'isInternal'), `${name}.isInternal`).toBe(true)
      expect(Reflect.get(fn as object, 'isQuery'), `${name}.isQuery`).toBe(true)
      expect(Reflect.get(fn as object, 'isPublic'), `${name}.isPublic`).not.toBe(true)
      expect(Reflect.get(fn as object, 'isMutation'), `${name}.isMutation`).not.toBe(true)
      expect(Reflect.get(fn as object, 'isAction'), `${name}.isAction`).not.toBe(true)
    }
  })

  test('strips ALL disallowed fields and leaks ZERO prompt/answer/key/prose/PII/secret canaries across all 4 queries', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(BASE_TIME + 1_000)
    vi.stubEnv('OPENROUTER_API_KEY', CANARIES.openrouterSecret)
    vi.stubEnv('CF_ACCOUNT_ID', CANARIES.cfAccountIdSecret)
    vi.stubEnv('CLOUDFLARE_AI_GATEWAY_ID', CANARIES.cfGatewayIdSecret)
    vi.stubEnv('NUXT_BETTER_AUTH_SECRET', CANARIES.betterAuthSecret)
    vi.stubEnv('BETTER_AUTH_SECRET', CANARIES.fallbackAuthSecret)
    // Inject a secret-like string into a model env var to prove unsafe tokens are filtered out.
    vi.stubEnv('LEARN_V2_MASTERY_MODEL', `model with space ${CANARIES.openrouterSecret}`)

    const t = convexTest({ schema, modules, transactionLimits: true })
    await t.run(async ctx => {
      await seedRichCandidateWithCanaries(ctx, CANARIES.rawPrincipal, BASE_TIME)
    })

    const asOf = BASE_TIME + 1_000
    const [config, candidatesIndexed, candidatesBatch, families, runsPhase1, runsPhase2] = await t.query(async ctx => {
      const config = await ctx.runQuery(internal.learnV2MeasurementInventory.inventoryDeploymentConfiguration, { asOf })
      const candidatesIndexed = await ctx.runQuery(internal.learnV2MeasurementInventory.inventoryCandidateReadiness, { asOf })
      const candidatesBatch = await ctx.runQuery(internal.learnV2MeasurementInventory.inventoryCandidateReadiness, {
        userIds: [CANARIES.rawPrincipal],
        asOf,
      })
      const families = await ctx.runQuery(internal.learnV2MeasurementInventory.inventoryMeasurementFamilies, { asOf })
      const runsPhase1 = await ctx.runQuery(internal.learnV2MeasurementInventory.inventoryScorerAndReportRuns, { asOf })
      const runsPhase2 = await ctx.runQuery(internal.learnV2MeasurementInventory.inventoryScorerAndReportRuns, {
        asOf,
        cursor: runsPhase1.nextCursor,
      })
      const metrics = await ctx.meta.getTransactionMetrics()
      expect(metrics.documentsWritten.used).toBe(0)
      expect(metrics.functionsScheduled.used).toBe(0)
      return [config, candidatesIndexed, candidatesBatch, families, runsPhase1, runsPhase2] as const
    })

    assertPayloadFree(config, 'inventoryDeploymentConfiguration')
    assertPayloadFree(candidatesIndexed, 'inventoryCandidateReadiness (indexed)')
    assertPayloadFree(candidatesBatch, 'inventoryCandidateReadiness (batch)')
    assertPayloadFree(families, 'inventoryMeasurementFamilies')
    assertPayloadFree(runsPhase1, 'inventoryScorerAndReportRuns (report_runs)')
    assertPayloadFree(runsPhase2, 'inventoryScorerAndReportRuns (scoring_executions)')
    expect(runsPhase1.phase).toBe('report_runs')
    expect(runsPhase2.phase).toBe('scoring_executions')
    expect(runsPhase2.complete).toBe(true)

    // Assert exact top-level allowlisted key sets.
    expect(Object.keys(config).sort()).toEqual([...INVENTORY_FIELD_ALLOWLISTS.deploymentConfiguration].sort())
    expect(Object.keys(candidatesIndexed.candidates[0]!).sort()).toEqual([...INVENTORY_FIELD_ALLOWLISTS.candidateReadiness].sort())
    expect(Object.keys(families.families[0]!).sort()).toEqual([...INVENTORY_FIELD_ALLOWLISTS.measurementFamily].sort())
    expect(Object.keys(families.families[0]!.items.forms[0]!).sort()).toEqual([...INVENTORY_FIELD_ALLOWLISTS.measurementItem].sort())
    expect(Object.keys(runsPhase1.reportRuns.runs[0]!).sort()).toEqual([...INVENTORY_FIELD_ALLOWLISTS.reportRun].sort())
    expect(Object.keys(runsPhase2.scoringExecutions.configurations[0]!).sort()).toEqual([...INVENTORY_FIELD_ALLOWLISTS.scorerConfigurationSummary].sort())

    // Verify boolean credential presence is true without revealing secret strings.
    expect(config.credentialPresence).toEqual({
      openrouterApiKeyPresent: true,
      cloudflareAccountIdPresent: true,
      cloudflareAiGatewayIdPresent: true,
      measurementDeliveryProviderReady: true,
      cursorSigningSecretPresent: true,
    })
    expect(config.scorerRegistry.configuredBaselineModels.masteryModel).toBeNull()
  })
})

describe('inventoryDeploymentConfiguration', () => {
  test('reports default-off capability flags, null protocol as unconfigured, empty registries, and explicit gaps', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(BASE_TIME + 5_000)
    vi.stubEnv('OPENROUTER_API_KEY', '')
    vi.stubEnv('CF_ACCOUNT_ID', '')
    vi.stubEnv('CLOUDFLARE_AI_GATEWAY_ID', '')
    vi.stubEnv('NUXT_BETTER_AUTH_SECRET', '')
    vi.stubEnv('BETTER_AUTH_SECRET', '')
    vi.stubEnv('LEARN_V2_ENABLED', 'false')

    const t = convexTest({ schema, modules, transactionLimits: true })
    const result = await t.query(internal.learnV2MeasurementInventory.inventoryDeploymentConfiguration, {})

    expect(result.inventoryVersion).toBe(LEARN_MEASUREMENT_INVENTORY_VERSION)
    expect(result.asOf).toBe(BASE_TIME + 5_000)
    expect(result.deployment.frontendDeploymentId).toBe('unknown')
    expect(result.deployment.backendDeploymentId).toBe('unknown')
    expect(result.deployment.frontendReleaseSha).toBe('unknown')
    expect(result.deployment.backendReleaseSha).toBe('unknown')
    expect(result.deployment.settingsRevision).toBe('unknown')

    expect(result.capabilities.measurement).toEqual({
      enrollment: false,
      delivery: false,
      responses: false,
      scoring: false,
      reports: false,
      todayCanvasChecks: false,
    })
    expect(result.capabilities.teachingEpochs).toEqual({
      hasApprovedTeachingEpochs: false,
      approvedTeachingEpochCount: 0,
      priorApprovedTeachingEpochRefCount: 0,
      approvedEpochs: [],
      admissionControls: {
        phaseDAdmission: false,
        phaseDCanvasAdmission: false,
      },
    })
    expect(result.protocol.status).toBe('unconfigured')
    expect(result.protocol.version).toBeNull()
    expect(result.scorerRegistry.status).toBe('unconfigured')
    expect(result.scorerRegistry.verifiedModelAliasCount).toBe(0)
    expect(result.reportApprovalCatalogue.status).toBe('unconfigured')
    expect(result.reportApprovalCatalogue.approvalCount).toBe(0)
    expect(result.credentialPresence.measurementDeliveryProviderReady).toBe(false)
    expect(result.gaps).toEqual([
      'cursor_signing_secret_missing',
      'deployment_ids_unknown',
      'measurement_delivery_credentials_missing',
      'protocol_unconfigured',
      'release_shas_unknown',
      'report_approval_catalogue_unconfigured',
      'scorer_registry_unconfigured',
      'settings_revision_unknown',
    ])
  })

  test('projects configured protocol, scorer registry, and report approvals without leaking viewer principals or owner lists', async () => {
    const definition = {
      configurationId: 'baseline.strict.v1',
      configurationVersion: '1.0.0',
      kind: 'strict_prospective' as const,
      requestedModel: 'openai/gpt-5.4-mini',
      endpoint: 'openai/gpt-5.4-mini:nitro',
      identity: {
        mappingVersion: 'identity.v1',
        canonicalModel: 'gpt-5.4-mini-2026-04-01',
        family: 'gpt-5.4',
        snapshotAssurance: 'documented_snapshot' as const,
        verifiedReturnedModels: ['gpt-5.4-mini-2026-04-01'],
      },
    }
    const sealed = await sealLearnScorerConfiguration(definition)
    const registry = await createLearnScorerRegistry({
      epoch: 'baseline.epoch.v1',
      configurations: [{ definition, expectedDigest: sealed.binding.configurationDigest }],
      legacyAllowlist: [],
      prospectiveConfigurationId: definition.configurationId,
    })
    const protocol: LearnMeasurementProtocol = {
      version: 'protocol.v1',
      epoch: 'baseline.epoch.v1',
      baselineSha: 'a'.repeat(40),
      cohortVersion: 'cohort.v1',
      schedulingPolicyVersion: 'schedule.v1',
      enrollmentStartAt: BASE_TIME,
      enrollmentEndAt: BASE_TIME + 14 * 86_400_000,
      flows: ['v2_today'],
      anchorKind: 'sealed_cold',
      coldWindowMs: 86_400_000,
      disambiguation: 'earlier',
      replacementReasons: ['novel_item_unavailable'],
      windows: [
        { horizonDays: 7, dueMinute: 540, openDayOffset: 0, openMinute: 0, closeDayOffset: 1, closeMinute: 0 },
        { horizonDays: 30, dueMinute: 540, openDayOffset: 0, openMinute: 0, closeDayOffset: 1, closeMinute: 0 },
      ],
      scoringBinding: sealed.binding,
    }
    const approvals: LearnReportApproval[] = [{
      tokenIdentifier: CANARIES.approvalViewerPrincipal,
      principalBindingVersion: 'binding.v1',
      grantVersion: 'grant.v1',
      cohortVersion: 'cohort.v1',
      epoch: 'baseline.epoch.v1',
      protocolVersion: 'protocol.v1',
      baselineSha: 'a'.repeat(40),
      frozenAt: BASE_TIME,
      owners: [CANARIES.approvalOwnerPrincipal, 'https://auth.example|owner-2'],
      replacementPolicy: { kind: 'secondary_only' },
      evidenceClass: 'live',
    }]

    const projected = await projectDeploymentConfiguration({
      asOf: BASE_TIME,
      measurementCapabilities: LEARN_MEASUREMENT_CAPABILITIES,
      hasApprovedTeachingEpochs: false,
      approvedTeachingEpochs: [],
      priorApprovedTeachingEpochRefs: [],
      teachingAdmissionControls: { phaseDAdmission: false, phaseDCanvasAdmission: false },
      protocol,
      scorerRegistry: registry,
      savedScorer: sealed,
      reportApprovals: approvals,
      env: {
        OPENROUTER_API_KEY: CANARIES.openrouterSecret,
        CF_ACCOUNT_ID: CANARIES.cfAccountIdSecret,
        CLOUDFLARE_AI_GATEWAY_ID: CANARIES.cfGatewayIdSecret,
        NUXT_BETTER_AUTH_SECRET: CANARIES.betterAuthSecret,
        LEARN_V2_ENABLED: 'true',
        LEARN_V2_MASTERY_MODEL: 'openai/gpt-5.4-mini',
      },
    })

    assertPayloadFree(projected, 'configured deployment projection')
    expect(projected.deployment.frontendReleaseSha).toBe('unknown')
    expect(projected.deployment.backendReleaseSha).toBe('unknown')
    expect(projected.protocol.baselineSha).toBe('a'.repeat(40))
    expect(projected.protocol.status).toBe('configured')
    expect(projected.protocol.windowHorizons).toEqual([7, 30])
    expect(projected.protocol.windowPolicyDigest).toMatch(/^sha256:[a-f0-9]{64}$/u)
    expect(projected.protocol.scoringBinding?.requestedModel).toBe('openai/gpt-5.4-mini')
    expect(projected.protocol.scoringBinding?.endpoint).toBe('openai/gpt-5.4-mini:nitro')
    expect(projected.scorerRegistry.status).toBe('configured')
    expect(projected.scorerRegistry.verifiedModelAliasCount).toBe(1)
    expect(projected.scorerRegistry.verifiedModelAliases[0]?.returnedModel).toBe('gpt-5.4-mini-2026-04-01')
    expect(projected.scorerRegistry.configuredBaselineModels.masteryModel).toBe('openai/gpt-5.4-mini')
    expect(projected.reportApprovalCatalogue.status).toBe('configured')
    expect(projected.reportApprovalCatalogue.approvalCount).toBe(1)
    expect(projected.reportApprovalCatalogue.entries[0]?.ownerCount).toBe(2)
    expect(projected.reportApprovalCatalogue.entries[0]?.viewerPrincipalDigest).toBe(
      await inventoryCandidateRef(CANARIES.approvalViewerPrincipal),
    )
    expect(projected.gaps).toEqual([
      'deployment_ids_unknown',
      'release_shas_unknown',
      'settings_revision_unknown',
    ])
  })
})

describe('inventoryCandidateReadiness', () => {
  test('classifies prospective_clean, legacy_or_exposed, tombstoned, unknown, and revoked candidates with asOf pinning', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(BASE_TIME)
    const t = convexTest({ schema, modules, transactionLimits: true })

    const cleanUser = 'https://auth.example|candidate-clean'
    const exposedUser = 'https://auth.example|candidate-exposed'
    const unknownUser = 'https://auth.example|candidate-unknown'
    const revokedUser = 'https://auth.example|candidate-revoked'
    const missingUser = 'https://auth.example|candidate-missing'

    await t.run(async ctx => {
      // 1. Clean candidate: entitled, accepted T0, catalog enabled + prospective_complete, watermark complete, denied-only exposure.
      await ctx.db.insert('users', {
        tokenIdentifier: cleanUser,
        name: 'Clean Learner',
        learnV2Entitlement: { enabled: true, updatedAt: BASE_TIME },
      })
      const cleanFolder = await ctx.db.insert('folders', { userId: cleanUser, name: 'F1', documentCount: 1 })
      const cleanDoc = await ctx.db.insert('documents', {
        userId: cleanUser, folderId: cleanFolder, filename: 'doc.txt', fileSize: 10, status: 'success',
        sourceRevision: 'r1', contentHash: 'h1',
      })
      const cleanVoid = await ctx.db.insert('learningVoids', {
        userId: cleanUser, folderId: cleanFolder, title: 'V1', status: 'active', revision: 1, createdAt: BASE_TIME, updatedAt: BASE_TIME,
      })
      const cleanIdentity = await ctx.db.insert('learnSourceIdentities', {
        userId: cleanUser, learningVoidId: cleanVoid, origin: 'folder_document', externalKey: 'k1', folderDocumentId: cleanDoc,
      })
      await ctx.db.insert('learnSourceSnapshots', {
        userId: cleanUser, learningVoidId: cleanVoid, sourceIdentityId: cleanIdentity, revision: 1, recordRevision: 1,
        status: 'user_accepted', effectiveStatus: 'user_accepted', rightsStatus: 'permitted', conflictStatus: 'clear',
        contentHash: 'h1', sourceRevision: 'r1', createdAt: BASE_TIME, acceptedAt: BASE_TIME,
      })
      await ctx.db.insert('learnAssessmentCatalogs', {
        userId: cleanUser, storageVersion: 'learn-v2.measurement-storage.v1', createdAt: BASE_TIME - 1000,
        catalogRevision: 2, instrumentationEpoch: 'epoch.v1', historyCompleteness: 'prospective_complete',
        historyBasisVersion: 'basis.v1', historyCoverageWatermark: 'wm.v1', measurementCapability: { enabled: true },
      })
      await ctx.db.insert('learnMeasurementSourceWatermarks', {
        userId: cleanUser, storageVersion: 'learn-v2.measurement-storage.v1', createdAt: BASE_TIME,
        sequence: 4, sourceVersion: LEARN_V2_MEASUREMENT_REPORT_SOURCE_VERSION, dueWorkThrough: BASE_TIME,
        historyCoverage: 'complete', updatedAt: BASE_TIME,
      })
      // A requested_denied exposure must not taint prospective_clean.
      await ctx.db.insert('learnAssessmentExposures', {
        userId: cleanUser, storageVersion: 'learn-v2.measurement-storage.v1', createdAt: BASE_TIME,
        purpose: 'assistance_requested_denied', status: 'requested_denied',
        projectionDigest: 'p1', deliveryReceiptHash: 'r1', serverTime: BASE_TIME,
        policyVersion: 'pol.v1', provenanceVersion: 'prov.v1',
      })

      // 2. Exposed candidate: has a granted exposure after catalog creation.
      await ctx.db.insert('users', {
        tokenIdentifier: exposedUser,
        name: 'Exposed Learner',
        learnV2Entitlement: { enabled: true, updatedAt: BASE_TIME },
      })
      await ctx.db.insert('learnAssessmentCatalogs', {
        userId: exposedUser, storageVersion: 'learn-v2.measurement-storage.v1', createdAt: BASE_TIME - 1000,
        catalogRevision: 1, instrumentationEpoch: 'epoch.v1', historyCompleteness: 'prospective_complete',
        historyBasisVersion: 'basis.v1', historyCoverageWatermark: 'wm.v1', measurementCapability: { enabled: true },
      })
      await ctx.db.insert('learnAssessmentExposures', {
        userId: exposedUser, storageVersion: 'learn-v2.measurement-storage.v1', createdAt: BASE_TIME,
        purpose: 'teaching', status: 'granted',
        projectionDigest: 'p2', deliveryReceiptHash: 'r2', serverTime: BASE_TIME,
        policyVersion: 'pol.v1', provenanceVersion: 'prov.v1',
      })

      // 3. Unknown candidate: no catalog, no watermark, disabled entitlement, tombstoned.
      await ctx.db.insert('users', {
        tokenIdentifier: unknownUser,
        name: 'Unknown Learner',
        learnV2Entitlement: { enabled: false, updatedAt: BASE_TIME },
      })
      await ctx.db.insert('accountDeletionJobs', {
        userId: unknownUser, status: 'complete', phase: 'complete', startedAt: BASE_TIME, updatedAt: BASE_TIME,
      })

      // 4. Revoked candidate: watermark revoked at BASE_TIME + 5000 (tests asOf pinning!).
      await ctx.db.insert('users', {
        tokenIdentifier: revokedUser,
        name: 'Revoked Learner',
        learnV2Entitlement: { enabled: true, updatedAt: BASE_TIME },
      })
      await ctx.db.insert('learnAssessmentCatalogs', {
        userId: revokedUser, storageVersion: 'learn-v2.measurement-storage.v1', createdAt: BASE_TIME,
        catalogRevision: 3, instrumentationEpoch: 'epoch.v1', historyCompleteness: 'unknown',
        historyBasisVersion: 'basis.v1', historyCoverageWatermark: 'wm.v1', measurementCapability: { enabled: false },
      })
      await ctx.db.insert('learnMeasurementSourceWatermarks', {
        userId: revokedUser, storageVersion: 'learn-v2.measurement-storage.v1', createdAt: BASE_TIME,
        sequence: 9, sourceVersion: LEARN_V2_MEASUREMENT_REPORT_SOURCE_VERSION, dueWorkThrough: null,
        historyCoverage: 'unknown', updatedAt: BASE_TIME + 5_000, reportRevokedAt: BASE_TIME + 5_000,
      })
    })

    const batchAtBase = await t.query(internal.learnV2MeasurementInventory.inventoryCandidateReadiness, {
      userIds: [cleanUser, exposedUser, unknownUser, revokedUser, missingUser],
      asOf: BASE_TIME,
    })

    expect(batchAtBase.mode).toBe('explicit_batch')
    expect(batchAtBase.isDone).toBe(true)
    expect(batchAtBase.nextCursor).toBeNull()
    expect(batchAtBase.candidates).toHaveLength(5)

    const [clean, exposed, unknown, revokedBefore, missing] = batchAtBase.candidates
    expect(clean).toMatchObject({
      candidateRef: await inventoryCandidateRef(cleanUser),
      inputIndex: 0,
      userRecordPresent: true,
      entitlement: { learnV2Status: 'enabled', learnV2Enabled: true },
      tombstone: { present: false, deletionStatus: 'none' },
      acceptedT0: { availability: 'available', verifiedAcceptedCount: 1, scanTruncated: false },
      exposureHistory: { classification: 'prospective_clean', reasonCodes: [] },
      catalog: {
        present: true,
        integrity: 'valid',
        measurementCapabilityStatus: 'enabled',
        measurementCapabilityEnabled: true,
        catalogRevision: 2,
        instrumentationEpoch: 'epoch.v1',
        historyCompleteness: 'prospective_complete',
      },
      watermark: { present: true, sequence: 4, historyCoverage: 'complete', reportRevoked: false },
      gaps: [],
    })

    expect(exposed?.exposureHistory.classification).toBe('legacy_or_exposed')
    expect(exposed?.exposureHistory.reasonCodes).toContain('prior_assessment_exposure')
    expect(exposed?.acceptedT0.availability).toBe('unavailable')

    expect(unknown?.entitlement.learnV2Status).toBe('disabled')
    expect(unknown?.tombstone).toEqual({ present: true, deletionStatus: 'complete' })
    expect(unknown?.catalog).toMatchObject({ present: false, historyCompleteness: 'unknown', measurementCapabilityStatus: 'unknown' })
    expect(unknown?.watermark).toMatchObject({ present: false, historyCoverage: 'unknown', reportRevoked: 'unknown' })
    expect(unknown?.exposureHistory.classification).toBe('unknown')

    // At BASE_TIME, revocation at BASE_TIME + 5000 has not taken effect yet, and
    // mutable watermark fields updated after asOf fail closed with an explicit gap.
    expect(revokedBefore?.watermark).toEqual({
      present: true,
      integrity: 'valid',
      sequence: null,
      historyCoverage: 'unknown',
      dueWorkThrough: null,
      reportRevoked: false,
      updatedAt: null,
    })
    expect(revokedBefore?.gaps).toContain('watermark_updated_after_as_of')
    expect(revokedBefore?.catalog.measurementCapabilityStatus).toBe('disabled')
    expect(revokedBefore?.exposureHistory.classification).toBe('unknown')

    // At BASE_TIME + 5000, revocation IS visible and watermark mutable fields resolve.
    const batchAfterRevocation = await t.query(internal.learnV2MeasurementInventory.inventoryCandidateReadiness, {
      userIds: [revokedUser],
      asOf: BASE_TIME + 5_000,
    })
    expect(batchAfterRevocation.candidates[0]?.watermark).toMatchObject({
      present: true,
      sequence: 9,
      reportRevoked: true,
      updatedAt: BASE_TIME + 5_000,
    })
    expect(batchAfterRevocation.candidates[0]?.gaps).toContain('watermark_report_revoked')
    expect(batchAfterRevocation.candidates[0]?.gaps).not.toContain('watermark_updated_after_as_of')

    // Missing user explicitly flagged as unknown, never guessed.
    expect(missing).toMatchObject({
      inputIndex: 4,
      userRecordPresent: false,
      entitlement: { learnV2Status: 'unknown' },
      gaps: expect.arrayContaining(['user_record_missing', 'catalog_missing', 'watermark_missing']),
    })
  })

  test('completes cursor pagination across multiple user pages and flags scan-bound truncation as unknown', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(BASE_TIME)
    const t = convexTest({ schema, modules, transactionLimits: true })

    const userIds = Array.from({ length: 5 }, (_, index) => `https://auth.example|paged-user-${index}`)
    await t.run(async ctx => {
      for (const userId of userIds) {
        await ctx.db.insert('users', {
          tokenIdentifier: userId,
          name: `User ${userId}`,
          learnV2Entitlement: { enabled: true, updatedAt: BASE_TIME },
        })
      }
      // Exceed exposure scan bound (64) on user 0 to verify explicit unknown gap flagging.
      const overflowUser = userIds[0]!
      await ctx.db.insert('learnAssessmentCatalogs', {
        userId: overflowUser, storageVersion: 'learn-v2.measurement-storage.v1', createdAt: BASE_TIME - 1000,
        catalogRevision: 1, instrumentationEpoch: 'epoch.v1', historyCompleteness: 'prospective_complete',
        historyBasisVersion: 'basis.v1', historyCoverageWatermark: 'wm.v1', measurementCapability: { enabled: true },
      })
      for (let i = 0; i < INVENTORY_LIMITS.maxCandidateExposuresScanned + 2; i++) {
        await ctx.db.insert('learnAssessmentExposures', {
          userId: overflowUser, storageVersion: 'learn-v2.measurement-storage.v1', createdAt: BASE_TIME,
          purpose: 'assistance_requested_denied', status: 'requested_denied',
          projectionDigest: `p-${i}`, deliveryReceiptHash: `r-${i}`, serverTime: BASE_TIME,
          policyVersion: 'pol.v1', provenanceVersion: 'prov.v1',
        })
      }
    })

    const seenRefs: string[] = []
    let cursor: string | null = null
    let pageCount = 0
    do {
      const page: FunctionReturnType<typeof internal.learnV2MeasurementInventory.inventoryCandidateReadiness> = await t.query(
        internal.learnV2MeasurementInventory.inventoryCandidateReadiness,
        {
          cursor,
          limit: 2,
          asOf: BASE_TIME,
        },
      )
      pageCount++
      expect(page.mode).toBe('indexed_users')
      seenRefs.push(...page.candidates.map(c => c.candidateRef))
      cursor = page.nextCursor
      if (page.isDone) expect(page.nextCursor).toBeNull()
    } while (cursor !== null)

    expect(pageCount).toBeGreaterThanOrEqual(3)
    expect(new Set(seenRefs).size).toBe(5)
    expect(seenRefs).toHaveLength(5)

    // Verify overflow user is classified as unknown with explicit truncation gap.
    const overflowCheck = await t.query(internal.learnV2MeasurementInventory.inventoryCandidateReadiness, {
      userIds: [userIds[0]!],
      asOf: BASE_TIME,
    })
    expect(overflowCheck.candidates[0]?.exposureHistory).toMatchObject({
      classification: 'unknown',
      scansTruncated: true,
      reasonCodes: expect.arrayContaining(['exposure_scan_truncated']),
    })
    expect(overflowCheck.candidates[0]?.gaps).toContain('exposure_history_scan_truncated')

    // Reject oversized batch and invalid combined arguments.
    await expect(t.query(internal.learnV2MeasurementInventory.inventoryCandidateReadiness, {
      userIds: Array.from({ length: INVENTORY_LIMITS.maxCandidatePageSize + 1 }, (_, i) => `u-${i}`),
    })).rejects.toThrow(/must not exceed/u)
    await expect(t.query(internal.learnV2MeasurementInventory.inventoryCandidateReadiness, {
      userIds: [userIds[0]!],
      cursor: 'some-cursor',
    })).rejects.toThrow(/Cannot combine/u)
  })

  test('verifies live backing documents, live folders, non-archived voids, non-purged excerpts, pilot stimulus exposures, and post-asOf entitlement mutations', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(BASE_TIME)
    const t = convexTest({ schema, modules, transactionLimits: true })

    const deletedDocUser = 'https://auth.example|t0-deleted-doc'
    const failedDocUser = 'https://auth.example|t0-failed-doc'
    const mismatchedDocUser = 'https://auth.example|t0-mismatched-doc'
    const archivedVoidUser = 'https://auth.example|t0-archived-void'
    const purgedExcerptUser = 'https://auth.example|t0-purged-excerpt'
    const validExcerptUser = 'https://auth.example|t0-valid-excerpt'
    const stimulusExposedUser = 'https://auth.example|pilot-stimulus-exposed'
    const postAsOfMutationUser = 'https://auth.example|post-asof-mutation'

    await t.run(async ctx => {
      const seedUser = async (userId: string) => {
        await ctx.db.insert('users', {
          tokenIdentifier: userId,
          name: `Learner ${userId}`,
          learnV2Entitlement: { enabled: true, updatedAt: BASE_TIME },
        })
        await ctx.db.insert('learnAssessmentCatalogs', {
          userId, storageVersion: 'learn-v2.measurement-storage.v1', createdAt: BASE_TIME - 1_000,
          catalogRevision: 1, instrumentationEpoch: 'epoch.v1', historyCompleteness: 'prospective_complete',
          historyBasisVersion: 'basis.v1', historyCoverageWatermark: 'wm.v1', measurementCapability: { enabled: true },
        })
      }

      // 1. Deleted backing document -> acceptedT0 unavailable.
      await seedUser(deletedDocUser)
      const f1 = await ctx.db.insert('folders', { userId: deletedDocUser, name: 'F1', documentCount: 1 })
      const d1 = await ctx.db.insert('documents', {
        userId: deletedDocUser, folderId: f1, filename: 'a.txt', fileSize: 10, status: 'success',
        sourceRevision: 'r1', contentHash: 'h1',
      })
      const v1 = await ctx.db.insert('learningVoids', {
        userId: deletedDocUser, folderId: f1, title: 'V1', status: 'active', revision: 1, createdAt: BASE_TIME, updatedAt: BASE_TIME,
      })
      const id1 = await ctx.db.insert('learnSourceIdentities', {
        userId: deletedDocUser, learningVoidId: v1, origin: 'folder_document', externalKey: 'k1', folderDocumentId: d1,
      })
      await ctx.db.insert('learnSourceSnapshots', {
        userId: deletedDocUser, learningVoidId: v1, sourceIdentityId: id1, revision: 1, recordRevision: 1,
        status: 'user_accepted', effectiveStatus: 'user_accepted', rightsStatus: 'permitted', conflictStatus: 'clear',
        contentHash: 'h1', sourceRevision: 'r1', createdAt: BASE_TIME, acceptedAt: BASE_TIME,
      })
      await ctx.db.delete(d1)

      // 2. Failed backing document -> acceptedT0 unavailable.
      await seedUser(failedDocUser)
      const f2 = await ctx.db.insert('folders', { userId: failedDocUser, name: 'F2', documentCount: 1 })
      const d2 = await ctx.db.insert('documents', {
        userId: failedDocUser, folderId: f2, filename: 'b.txt', fileSize: 10, status: 'failed',
        sourceRevision: 'r2', contentHash: 'h2',
      })
      const v2 = await ctx.db.insert('learningVoids', {
        userId: failedDocUser, folderId: f2, title: 'V2', status: 'active', revision: 1, createdAt: BASE_TIME, updatedAt: BASE_TIME,
      })
      const id2 = await ctx.db.insert('learnSourceIdentities', {
        userId: failedDocUser, learningVoidId: v2, origin: 'folder_document', externalKey: 'k2', folderDocumentId: d2,
      })
      await ctx.db.insert('learnSourceSnapshots', {
        userId: failedDocUser, learningVoidId: v2, sourceIdentityId: id2, revision: 1, recordRevision: 1,
        status: 'user_accepted', effectiveStatus: 'user_accepted', rightsStatus: 'permitted', conflictStatus: 'clear',
        contentHash: 'h2', sourceRevision: 'r2', createdAt: BASE_TIME, acceptedAt: BASE_TIME,
      })

      // 3. Mismatched backing document contentHash/sourceRevision -> acceptedT0 unavailable.
      await seedUser(mismatchedDocUser)
      const f3 = await ctx.db.insert('folders', { userId: mismatchedDocUser, name: 'F3', documentCount: 1 })
      const d3 = await ctx.db.insert('documents', {
        userId: mismatchedDocUser, folderId: f3, filename: 'c.txt', fileSize: 10, status: 'success',
        sourceRevision: 'r3-new', contentHash: 'h3-new',
      })
      const v3 = await ctx.db.insert('learningVoids', {
        userId: mismatchedDocUser, folderId: f3, title: 'V3', status: 'active', revision: 1, createdAt: BASE_TIME, updatedAt: BASE_TIME,
      })
      const id3 = await ctx.db.insert('learnSourceIdentities', {
        userId: mismatchedDocUser, learningVoidId: v3, origin: 'folder_document', externalKey: 'k3', folderDocumentId: d3,
      })
      await ctx.db.insert('learnSourceSnapshots', {
        userId: mismatchedDocUser, learningVoidId: v3, sourceIdentityId: id3, revision: 1, recordRevision: 1,
        status: 'user_accepted', effectiveStatus: 'user_accepted', rightsStatus: 'permitted', conflictStatus: 'clear',
        contentHash: 'h3-old', sourceRevision: 'r3-old', createdAt: BASE_TIME, acceptedAt: BASE_TIME,
      })

      // 4. Archived learningVoid -> acceptedT0 unavailable.
      await seedUser(archivedVoidUser)
      const f4 = await ctx.db.insert('folders', { userId: archivedVoidUser, name: 'F4', documentCount: 1 })
      const d4 = await ctx.db.insert('documents', {
        userId: archivedVoidUser, folderId: f4, filename: 'd.txt', fileSize: 10, status: 'success',
        sourceRevision: 'r4', contentHash: 'h4',
      })
      const v4 = await ctx.db.insert('learningVoids', {
        userId: archivedVoidUser, folderId: f4, title: 'V4', status: 'archived', revision: 1, createdAt: BASE_TIME, updatedAt: BASE_TIME,
      })
      const id4 = await ctx.db.insert('learnSourceIdentities', {
        userId: archivedVoidUser, learningVoidId: v4, origin: 'folder_document', externalKey: 'k4', folderDocumentId: d4,
      })
      await ctx.db.insert('learnSourceSnapshots', {
        userId: archivedVoidUser, learningVoidId: v4, sourceIdentityId: id4, revision: 1, recordRevision: 1,
        status: 'user_accepted', effectiveStatus: 'user_accepted', rightsStatus: 'permitted', conflictStatus: 'clear',
        contentHash: 'h4', sourceRevision: 'r4', createdAt: BASE_TIME, acceptedAt: BASE_TIME,
      })

      // 5. Non-folder-backed permitted snapshot whose excerpt was purged at <= asOf -> unavailable.
      await seedUser(purgedExcerptUser)
      const f5 = await ctx.db.insert('folders', { userId: purgedExcerptUser, name: 'F5', documentCount: 0 })
      const v5 = await ctx.db.insert('learningVoids', {
        userId: purgedExcerptUser, folderId: f5, title: 'V5', status: 'active', revision: 1, createdAt: BASE_TIME, updatedAt: BASE_TIME,
      })
      const id5 = await ctx.db.insert('learnSourceIdentities', {
        userId: purgedExcerptUser, learningVoidId: v5, origin: 'user_url', externalKey: 'https://example.test/5',
      })
      const snap5 = await ctx.db.insert('learnSourceSnapshots', {
        userId: purgedExcerptUser, learningVoidId: v5, sourceIdentityId: id5, revision: 1, recordRevision: 1,
        status: 'user_accepted', effectiveStatus: 'user_accepted', rightsStatus: 'permitted', conflictStatus: 'clear',
        createdAt: BASE_TIME, acceptedAt: BASE_TIME,
      })
      await ctx.db.insert('learnSourceExcerpts', {
        userId: purgedExcerptUser, sourceSnapshotId: snap5, locator: 'p1', excerpt: CANARIES.sourceExcerpt,
        rightsStatus: 'permitted', evidencePurgedAt: BASE_TIME,
      })

      // 6. Non-folder-backed permitted snapshot with live permitted excerpt -> available (and never leaks excerpt).
      await seedUser(validExcerptUser)
      const f6 = await ctx.db.insert('folders', { userId: validExcerptUser, name: 'F6', documentCount: 0 })
      const v6 = await ctx.db.insert('learningVoids', {
        userId: validExcerptUser, folderId: f6, title: 'V6', status: 'active', revision: 1, createdAt: BASE_TIME, updatedAt: BASE_TIME,
      })
      const id6 = await ctx.db.insert('learnSourceIdentities', {
        userId: validExcerptUser, learningVoidId: v6, origin: 'user_url', externalKey: 'https://example.test/6',
      })
      const snap6 = await ctx.db.insert('learnSourceSnapshots', {
        userId: validExcerptUser, learningVoidId: v6, sourceIdentityId: id6, revision: 1, recordRevision: 1,
        status: 'user_accepted', effectiveStatus: 'user_accepted', rightsStatus: 'permitted', conflictStatus: 'clear',
        createdAt: BASE_TIME, acceptedAt: BASE_TIME,
      })
      await ctx.db.insert('learnSourceExcerpts', {
        userId: validExcerptUser, sourceSnapshotId: snap6, locator: 'p1', excerpt: CANARIES.sourceExcerpt,
        rightsStatus: 'permitted',
      })

      // 7. Retired pilot stimulus exposure -> classified as legacy_or_exposed even without active exposures.
      await seedUser(stimulusExposedUser)
      await ctx.db.insert('learnPilotStimulusExposures', {
        userId: stimulusExposedUser,
        stimulusHash: `sha256:${'9'.repeat(64)}`,
      })

      // 8. User with post-asOf entitlement and teaching membership mutations -> unknown, never unconfigured/none.
      await ctx.db.insert('users', {
        tokenIdentifier: postAsOfMutationUser,
        name: 'Post-asOf Learner',
        learnV2Entitlement: { enabled: true, updatedAt: BASE_TIME + 5_000 },
        learnAdaptiveExperienceEntitlement: { enabled: false, updatedAt: BASE_TIME + 5_000 },
        learnTeachingMembership: {
          version: 'learn-v2.teaching-membership.v1',
          arm: 'treatment',
          epochId: 'epoch.v1',
          digest: `sha256:${'7'.repeat(64)}`,
          boundAt: BASE_TIME + 5_000,
        },
      })
    })

    const batch = await t.query(internal.learnV2MeasurementInventory.inventoryCandidateReadiness, {
      userIds: [
        deletedDocUser,
        failedDocUser,
        mismatchedDocUser,
        archivedVoidUser,
        purgedExcerptUser,
        validExcerptUser,
        stimulusExposedUser,
        postAsOfMutationUser,
      ],
      asOf: BASE_TIME,
    })
    assertPayloadFree(batch, 'T0 integrity and pilot stimulus regression batch')

    const [
      deletedRes,
      failedRes,
      mismatchedRes,
      archivedRes,
      purgedRes,
      validRes,
      stimulusRes,
      postAsOfRes,
    ] = batch.candidates

    expect(deletedRes?.acceptedT0).toMatchObject({ availability: 'unavailable', verifiedAcceptedCount: 0 })
    expect(failedRes?.acceptedT0).toMatchObject({ availability: 'unavailable', verifiedAcceptedCount: 0 })
    expect(mismatchedRes?.acceptedT0).toMatchObject({ availability: 'unavailable', verifiedAcceptedCount: 0 })
    expect(archivedRes?.acceptedT0).toMatchObject({ availability: 'unavailable', verifiedAcceptedCount: 0 })
    expect(purgedRes?.acceptedT0).toMatchObject({ availability: 'unavailable', verifiedAcceptedCount: 0 })
    expect(validRes?.acceptedT0).toMatchObject({ availability: 'available', verifiedAcceptedCount: 1 })

    expect(stimulusRes?.exposureHistory).toMatchObject({
      classification: 'legacy_or_exposed',
      pilotStimulusExposureCount: 1,
      reasonCodes: ['prior_pilot_stimulus_exposure'],
    })

    expect(postAsOfRes?.entitlement).toEqual({
      learnV2Status: 'unknown',
      learnV2Enabled: null,
      learnV2UpdatedAt: null,
      adaptiveExperienceStatus: 'unknown',
      adaptiveExperienceEnabled: null,
      adaptiveExperienceUpdatedAt: null,
      teachingMembershipArm: 'unknown',
      teachingMembershipEpochId: null,
    })
    expect(postAsOfRes?.gaps).toEqual(expect.arrayContaining([
      'learn_v2_entitlement_updated_after_as_of',
      'adaptive_experience_entitlement_updated_after_as_of',
      'teaching_membership_bound_after_as_of',
    ]))

    // Deleting the Void's folder invalidates acceptedT0 via getLiveFolder.
    await t.run(async ctx => {
      const folder = await ctx.db.query('folders').withIndex('by_userId', q => q.eq('userId', validExcerptUser)).unique()
      if (folder) await ctx.db.delete(folder._id)
    })
    const afterFolderDelete = await t.query(internal.learnV2MeasurementInventory.inventoryCandidateReadiness, {
      userIds: [validExcerptUser],
      asOf: BASE_TIME,
    })
    expect(afterFolderDelete.candidates[0]?.acceptedT0).toMatchObject({ availability: 'unavailable', verifiedAcceptedCount: 0 })
  })
})

describe('inventoryMeasurementFamilies', () => {
  test('paginates families across pages, reports statuses/forms/pilot separation coverage, respects asOf, and omits prompts/keys', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(BASE_TIME)
    const t = convexTest({ schema, modules, transactionLimits: true })
    const ownerId = 'https://auth.example|family-owner'

    await t.run(async ctx => {
      const f = await seedMeasurementStorage(ctx, ownerId)
      // Bind family 1 to a pilot space with an active marker, teaching lineage, validated_inventory
      // validation, and separation proofs for all 3 items.
      await ctx.db.patch(f.rows.learnMeasurementFamilies, {
        pilotSpaceId: f.learningVoidId,
        pilotScoped: true,
        status: 'empirically_supported',
        reasonCode: 'validated_inventory',
      })
      await ctx.db.patch(f.rows.learnMeasurementValidations, {
        reasonCode: 'validated_inventory',
      })
      await ctx.db.patch(f.rows.learnArtifactLineages, {
        classification: 'teaching',
        pilotSpaceId: f.learningVoidId,
      })
      await ctx.db.insert('learnPilotFolderTombstones', {
        userId: ownerId,
        folderId: f.folderId,
        learningVoidId: f.learningVoidId,
        objectiveId: f.scope.objectiveId,
        creationKey: 'pilot-family-test',
      })
      const items = await ctx.db
        .query('learnMeasurementItems')
        .withIndex('by_userId_and_familyId_and_familyRevision_and_formLabel', q =>
          q.eq('userId', ownerId).eq('familyId', f.rows.learnMeasurementFamilies).eq('familyRevision', 1))
        .take(6)
      for (const item of items) {
        const proofId = await seedSeparationProof(ctx, f)
        await ctx.db.patch(proofId, {
          check: {
            caseId: item.caseId,
            familyId: f.rows.learnMeasurementFamilies,
            familyRevision: 1,
            itemId: item._id,
            itemRevision: item.revision,
            scoringSpecId: item.scoringSpecId!,
            scoringSpecRevision: item.scoringSpecRevision,
            promptDigest: item.promptDigest,
            scoringDigest: item.scoringSpecDigest,
            supportManifestDigest: item.supportManifestDigest,
            sourceDigest: 'src-digest',
            rendererVersion: 'renderer.v1',
          },
        })
      }

      // Add a 2nd family (quarantined, 2 core forms, missing validation) and 3rd family (retired, created after asOf).
      const family1 = (await ctx.db.get(f.rows.learnMeasurementFamilies))!
      const { _id: _id1, _creationTime: _t1, pilotSpaceId: _p1, pilotScoped: _ps1, validationId: _v1, ...baseFamily } = family1
      await ctx.db.insert('learnMeasurementFamilies', {
        ...baseFamily,
        familyKey: 'family-quarantined',
        revision: 1,
        coreFormCount: 2,
        totalFormCount: 2,
        status: 'quarantined',
        reasonCode: 'drift_detected',
      })
      await ctx.db.insert('learnMeasurementFamilies', {
        ...baseFamily,
        familyKey: 'family-future-retired',
        revision: 1,
        coreFormCount: 2,
        totalFormCount: 2,
        status: 'retired',
        reasonCode: 'superseded',
        createdAt: BASE_TIME + 10_000,
      })
    })

    const collected = []
    let skippedTotal = 0
    let cursor: string | null = null
    let pages = 0
    do {
      const page: FunctionReturnType<typeof internal.learnV2MeasurementInventory.inventoryMeasurementFamilies> = await t.query(
        internal.learnV2MeasurementInventory.inventoryMeasurementFamilies,
        {
          userId: ownerId,
          cursor,
          limit: 1,
          asOf: BASE_TIME,
        },
      )
      pages++
      assertPayloadFree(page, `family page ${pages}`)
      collected.push(...page.families)
      skippedTotal += page.skippedAfterAsOfCount
      cursor = page.nextCursor
    } while (cursor !== null)

    expect(pages).toBeGreaterThanOrEqual(3)
    expect(skippedTotal).toBe(1)
    expect(collected).toHaveLength(2)

    const pilotFamily = collected.find(row => row.familyKey === 'family')!
    expect(pilotFamily).toMatchObject({
      status: 'empirically_supported',
      coreFormCount: 3,
      totalFormCount: 3,
      equivalenceVersion: 'equivalence.v1',
      pilotBinding: {
        isPilotBound: true,
        markerPresent: true,
        retiring: false,
        evidenceWithdrawn: false,
        activeTeachingLineageCount: 1,
        requiredSeparationPairCount: 3,
        activeSeparationProofCount: 3,
        separationCoverage: 'complete',
      },
      items: {
        scannedCount: 3,
        publishedCount: 3,
        publishedCoreCount: 3,
        publishedReserveCount: 0,
        publishedFormLabels: ['A', 'B', 'C'],
        coreFormLabels: ['A', 'B', 'C'],
        itemScanTruncated: false,
      },
    })

    const quarantined = collected.find(row => row.familyKey === 'family-quarantined')!
    expect(quarantined).toMatchObject({
      status: 'quarantined',
      coreFormCount: 2,
      totalFormCount: 2,
      validation: { present: false, decision: 'unknown' },
      pilotBinding: { isPilotBound: false, separationCoverage: 'not_applicable' },
      items: { publishedCount: 0, publishedFormLabels: [] },
    })
    expect(quarantined.gaps).toEqual(expect.arrayContaining([
      'incomplete_published_core_forms',
      'missing_family_validation',
      'total_form_count_mismatch',
    ]))
  })

  test('verifies >6 separation proofs, multi-lineage/revision coverage, withdrawn proof rows without marker timestamp, and unavailable/non-validated family gaps', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(BASE_TIME)
    const t = convexTest({ schema, modules, transactionLimits: true })
    const ownerId = 'https://auth.example|pilot-separation-owner'

    let extraLineageId!: Id<'learnArtifactLineages'>
    let staleProofId!: Id<'learnSeparationProofs'>
    let withdrawnProofId!: Id<'learnSeparationProofs'>
    let secondItemId!: Id<'learnMeasurementItems'>
    let validationId!: Id<'learnMeasurementValidations'>

    await t.run(async ctx => {
      const f = await seedMeasurementStorage(ctx, ownerId)
      validationId = f.rows.learnMeasurementValidations
      await ctx.db.patch(f.rows.learnMeasurementFamilies, {
        pilotSpaceId: f.learningVoidId,
        pilotScoped: true,
        status: 'empirically_supported',
        reasonCode: 'validated_inventory',
      })
      await ctx.db.patch(validationId, { reasonCode: 'validated_inventory' })
      await ctx.db.insert('learnPilotFolderTombstones', {
        userId: ownerId,
        folderId: f.folderId,
        learningVoidId: f.learningVoidId,
        objectiveId: f.scope.objectiveId,
        creationKey: 'pilot-sep-regression',
      })

      // Create 4 active teaching lineages (4 lineages x 3 items = 12 active proofs > old bound of 6).
      const baseLineage = (await ctx.db.get(f.rows.learnArtifactLineages))!
      await ctx.db.patch(f.rows.learnArtifactLineages, {
        classification: 'teaching',
        pilotSpaceId: f.learningVoidId,
      })
      const lineageIds: Id<'learnArtifactLineages'>[] = [f.rows.learnArtifactLineages]
      const { _id: _lid, _creationTime: _lct, ...lineageTemplate } = baseLineage
      for (let idx = 1; idx < 4; idx++) {
        const lid = await ctx.db.insert('learnArtifactLineages', {
          ...lineageTemplate,
          classification: 'teaching',
          pilotSpaceId: f.learningVoidId,
          key: `teaching-block-${idx}`,
        })
        lineageIds.push(lid)
      }

      const items = await ctx.db
        .query('learnMeasurementItems')
        .withIndex('by_userId_and_familyId_and_familyRevision_and_formLabel', q =>
          q.eq('userId', ownerId).eq('familyId', f.rows.learnMeasurementFamilies).eq('familyRevision', 1))
        .take(6)
      secondItemId = items[1]!._id

      for (const lineageId of lineageIds) {
        for (const item of items) {
          const proofId = await seedSeparationProof(ctx, f)
          await ctx.db.patch(proofId, {
            teaching: {
              lineageId,
              artifactId: `art-${lineageId}`,
              artifactRevision: '1',
              payloadDigest: 'p-digest',
              lineageManifestDigest: 'm-digest',
              teachingInventoryDigest: 'i-digest',
              sourceManifestDigest: 's-digest',
            },
            check: {
              caseId: item.caseId,
              familyId: f.rows.learnMeasurementFamilies,
              familyRevision: 1,
              itemId: item._id,
              itemRevision: item.revision,
              scoringSpecId: item.scoringSpecId!,
              scoringSpecRevision: item.scoringSpecRevision,
              promptDigest: item.promptDigest,
              scoringDigest: item.scoringSpecDigest,
              supportManifestDigest: item.supportManifestDigest,
              sourceDigest: 'src-digest',
              rendererVersion: 'renderer.v1',
            },
          })
          if (lineageId === lineageIds[0] && item._id === secondItemId) staleProofId = proofId
          if (lineageId === lineageIds[3] && item._id === items[2]!._id) withdrawnProofId = proofId
        }
      }

      // Add a 5th teaching lineage created AFTER BASE_TIME to test asOf + uncovered lineage transitions.
      extraLineageId = await ctx.db.insert('learnArtifactLineages', {
        ...lineageTemplate,
        classification: 'teaching',
        pilotSpaceId: f.learningVoidId,
        key: 'teaching-block-uncovered',
        createdAt: BASE_TIME + 5_000,
      })
    })

    // 1. At BASE_TIME: 4 lineages x 3 items = 12 active proofs -> complete without truncation!
    const fullPage = await t.query(internal.learnV2MeasurementInventory.inventoryMeasurementFamilies, {
      userId: ownerId,
      asOf: BASE_TIME,
    })
    assertPayloadFree(fullPage, '12-proof pilot separation coverage')
    expect(fullPage.families[0]?.pilotBinding).toMatchObject({
      activeTeachingLineageCount: 4,
      requiredSeparationPairCount: 12,
      activeSeparationProofCount: 12,
      separationCoverage: 'complete',
      evidenceWithdrawn: false,
    })
    expect(fullPage.families[0]?.gaps).toEqual([])

    // 2. At BASE_TIME + 5_000: 5th teaching lineage is active with no proofs -> partial + gap!
    const uncoveredLineagePage = await t.query(internal.learnV2MeasurementInventory.inventoryMeasurementFamilies, {
      userId: ownerId,
      asOf: BASE_TIME + 5_000,
    })
    expect(uncoveredLineagePage.families[0]?.pilotBinding).toMatchObject({
      activeTeachingLineageCount: 5,
      requiredSeparationPairCount: 15,
      activeSeparationProofCount: 12,
      separationCoverage: 'partial',
    })
    expect(uncoveredLineagePage.families[0]?.gaps).toContain('pilot_separation_incomplete')

    // 3. Stale itemRevision on a proof + withdrawn proof row (WITHOUT pilotMarker.evidenceWithdrawnAt)
    //    + invalidated published item + non-validated family validation reasonCode.
    await t.run(async ctx => {
      await ctx.db.delete(extraLineageId)
      const staleProof = (await ctx.db.get(staleProofId))!
      await ctx.db.patch(staleProofId, {
        check: { ...staleProof.check, itemRevision: 99 },
      })
      await ctx.db.patch(withdrawnProofId, {
        withdrawnAt: BASE_TIME + 2_000,
      })
      await ctx.db.patch(secondItemId, {
        evidenceStatus: 'evidence_unavailable',
        invalidatedAt: BASE_TIME + 2_000,
      })
      await ctx.db.patch(validationId, {
        reasonCode: 'fixture_only',
      })
    })

    // At BASE_TIME: withdrawnProofId has withdrawnAt > asOf so it is still active at asOf,
    // while staleProofId has mismatched itemRevision -> 11/12 partial coverage, NOT withdrawn!
    const atBaseAfterPatches = await t.query(internal.learnV2MeasurementInventory.inventoryMeasurementFamilies, {
      userId: ownerId,
      asOf: BASE_TIME,
    })
    expect(atBaseAfterPatches.families[0]?.pilotBinding).toMatchObject({
      activeTeachingLineageCount: 4,
      requiredSeparationPairCount: 12,
      activeSeparationProofCount: 11,
      separationCoverage: 'partial',
      evidenceWithdrawn: false,
    })
    expect(atBaseAfterPatches.families[0]?.items.publishedCoreCount).toBe(2)
    expect(atBaseAfterPatches.families[0]?.gaps).toEqual(expect.arrayContaining([
      'family_validation_non_validated_reason',
      'incomplete_published_core_forms',
      'pilot_separation_incomplete',
      'published_item_evidence_unavailable',
    ]))
    expect(atBaseAfterPatches.families[0]?.gaps).not.toContain('pilot_evidence_withdrawn')

    // At BASE_TIME + 2_000: withdrawnProofId is withdrawn even though pilotMarker.evidenceWithdrawnAt is unset ->
    // evidenceWithdrawn becomes true, coverage drops to 10/12, and pilot_evidence_withdrawn gap is emitted!
    const afterWithdrawal = await t.query(internal.learnV2MeasurementInventory.inventoryMeasurementFamilies, {
      userId: ownerId,
      asOf: BASE_TIME + 2_000,
    })
    expect(afterWithdrawal.families[0]?.pilotBinding).toMatchObject({
      activeTeachingLineageCount: 4,
      requiredSeparationPairCount: 12,
      activeSeparationProofCount: 10,
      separationCoverage: 'partial',
      evidenceWithdrawn: true,
    })
    expect(afterWithdrawal.families[0]?.gaps).toContain('pilot_evidence_withdrawn')
  })
})

describe('inventoryScorerAndReportRuns', () => {
  test('detects missing approvalDigest across multi-page scans and aggregates scorer metadata without leaking snapshots/verdicts', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(BASE_TIME)
    const t = convexTest({ schema, modules, transactionLimits: true })
    const ownerId = 'https://auth.example|report-scorer-owner'

    let missingDigestRunId!: Id<'learnMeasurementReportRuns'>
    await t.run(async ctx => {
      const f = await seedMeasurementStorage(ctx, ownerId)
      const baseRun = (await ctx.db.get(f.rows.learnMeasurementReportRuns))!
      const { _id: _runId, _creationTime: _runTime, ...runFields } = baseRun

      // Run 1 (seeded): patch WITH indexed approvalDigest (sealed).
      await ctx.db.patch(f.rows.learnMeasurementReportRuns, {
        approvalDigest: `sha256:${'a'.repeat(64)}`,
        status: 'sealed',
        cursor: JSON.stringify({ syntheticEvidence: false }),
      })
      // Run 2: WITH indexed approvalDigest (failed).
      await ctx.db.insert('learnMeasurementReportRuns', {
        ...runFields,
        approvalDigest: `sha256:${'b'.repeat(64)}`,
        status: 'failed',
        reasonCode: 'report_unavailable',
        createdAt: BASE_TIME + 1,
      })
      // Run 3: MISSING approvalDigest (building) — lands on page 2 with limit=2!
      missingDigestRunId = await ctx.db.insert('learnMeasurementReportRuns', {
        ...runFields,
        approvalDigest: undefined,
        status: 'building',
        createdAt: BASE_TIME + 2,
      })
      // Run 4: created AFTER asOf — must be excluded by asOf pinning!
      await ctx.db.insert('learnMeasurementReportRuns', {
        ...runFields,
        approvalDigest: undefined,
        status: 'stale',
        createdAt: BASE_TIME + 50_000,
      })

      // Scoring executions: 5 rows across 3 pages (limit=2) covering verified model, mismatch model, and deterministic!
      const baseExec = (await ctx.db.get(f.rows.learnScoringExecutions))!
      const { _id: _execId, _creationTime: _execTime, ...execFields } = baseExec
      // Exec 1 (seeded): verified model scorer
      await ctx.db.patch(f.rows.learnScoringExecutions, {
        frozenConfiguration: {
          digest: f.scoringBinding.configurationDigest,
          snapshot: JSON.stringify({
            requestedModel: 'fixture-model',
            secret: CANARIES.scorerSnapshotRaw,
            components: { requestSettingsDigest: `sha256:${'c'.repeat(64)}` },
          }),
        },
        observedIdentity: {
          status: 'verified',
          requestedScorerModel: 'fixture-model',
          returnedScorerModel: 'fixture-model-2026',
          generationId: 'gen-1',
          servingProvider: 'openrouter-verified-upstream',
          upstreamRequestId: 'req-1',
          endpoint: 'provider/fixture-model',
          revision: 'rev-1',
          fingerprint: 'fp-1',
          observationSource: 'openrouter_generation',
          observationVersion: 'obs.v1',
          observedAt: BASE_TIME,
        },
        outcome: 'validated',
        verdict: {
          criterionResults: [{ key: CANARIES.verdictCriterion, awarded: true }],
          misconceptionTags: [CANARIES.verdictMisconception],
          scorePercent: 95,
          verdictDigest: `sha256:${'d'.repeat(64)}`,
          responseDigest: 'answer-hash',
        },
      })
      // Exec 2: same verified model config (should aggregate count = 2!)
      await ctx.db.insert('learnScoringExecutions', {
        ...execFields,
        dispatchOrdinal: 2,
        frozenConfiguration: {
          digest: f.scoringBinding.configurationDigest,
          snapshot: JSON.stringify({
            requestedModel: 'fixture-model',
            components: { requestSettingsDigest: `sha256:${'c'.repeat(64)}` },
          }),
        },
        observedIdentity: {
          status: 'verified',
          requestedScorerModel: 'fixture-model',
          returnedScorerModel: 'fixture-model-2026',
          generationId: 'gen-2',
          servingProvider: 'openrouter-verified-upstream',
          upstreamRequestId: 'req-2',
          endpoint: 'provider/fixture-model',
          revision: 'rev-1',
          fingerprint: 'fp-1',
          observationSource: 'openrouter_generation',
          observationVersion: 'obs.v1',
          observedAt: BASE_TIME,
        },
        outcome: 'error',
      })
      // Exec 3: mismatch upstream — verifiedUpstream MUST be null while observedUpstream preserves provider!
      await ctx.db.insert('learnScoringExecutions', {
        ...execFields,
        dispatchOrdinal: 3,
        observedIdentity: {
          status: 'mismatch',
          requestedScorerModel: 'fixture-model',
          returnedScorerModel: 'unexpected-model',
          generationId: 'gen-3',
          servingProvider: 'unverified-upstream',
          upstreamRequestId: 'req-3',
          endpoint: null,
          revision: null,
          fingerprint: null,
          observationSource: 'openrouter_generation',
          observationVersion: 'obs.v1',
          observedAt: BASE_TIME,
        },
        outcome: 'refused',
      })
      // Exec 4 & 5: deterministic scorer executions (causes 3rd page after reportRuns already finished!)
      for (const ordinal of [4, 5]) {
        await ctx.db.insert('learnScoringExecutions', {
          ...execFields,
          dispatchOrdinal: ordinal,
          scoringBinding: {
            kind: 'deterministic',
            engineVersion: 'keyed-scorer.v1',
            thresholdVersion: 'threshold.v1',
            thresholdPercent: 80,
            transitionVersion: 'learn-v2.mastery-transition.v1',
          },
          frozenConfiguration: { digest: `sha256:${'e'.repeat(64)}`, snapshot: CANARIES.scorerSnapshotRaw },
          observedIdentity: { status: 'deterministic', engineVersion: 'keyed-scorer.v1' },
          outcome: 'validated',
        })
      }
    })

    const pages: ScorerAndReportInventoryPage[] = []
    let cursor: string | null = null
    do {
      const page: FunctionReturnType<typeof internal.learnV2MeasurementInventory.inventoryScorerAndReportRuns> = await t.query(
        internal.learnV2MeasurementInventory.inventoryScorerAndReportRuns,
        {
          userId: ownerId,
          cursor,
          limit: 2,
          asOf: BASE_TIME + 100,
        },
      )
      assertPayloadFree(page, `scorer-report page ${pages.length + 1}`)
      pages.push(page)
      cursor = page.nextCursor
    } while (cursor !== null)

    expect(pages).toHaveLength(5)
    // Page 1 scanned 2 runs with approvalDigest, but reportRuns is NOT complete yet -> must report 'unknown', never true!
    expect(pages[0]?.phase).toBe('report_runs')
    expect(pages[0]?.reportRuns.complete).toBe(false)
    expect(pages[0]?.missingApprovalDigestCount).toBe(0)
    expect(pages[0]?.allRunsHaveApprovalDigest).toBe('unknown')
    expect(pages[0]?.complete).toBe(false)

    // Page 2 finishes reportRuns (finding the missing digest + skipping the future asOf run), then transitions to scoringExecutions!
    expect(pages[1]?.phase).toBe('report_runs')
    expect(pages[1]?.reportRuns.complete).toBe(true)
    expect(pages[1]?.reportRuns.skippedAfterAsOfCount).toBe(1)
    expect(pages[1]?.missingApprovalDigestCount).toBe(1)
    expect(pages[1]?.reportRuns.missingApprovalDigestRunIds).toEqual([missingDigestRunId])
    expect(pages[1]?.allRunsHaveApprovalDigest).toBe(false)
    expect(pages[1]?.scoringExecutions.complete).toBe(false)
    expect(pages[1]?.complete).toBe(false)

    // Pages 3-5 scan scoringExecutions with one `.paginate()` per query execution.
    expect(pages[2]?.phase).toBe('scoring_executions')
    expect(pages[2]?.reportRuns.scannedCount).toBe(0)
    expect(pages[2]?.complete).toBe(false)
    expect(pages[4]?.phase).toBe('scoring_executions')
    expect(pages[4]?.reportRuns.scannedCount).toBe(0)
    expect(pages[4]?.scoringExecutions.complete).toBe(true)
    expect(pages[4]?.complete).toBe(true)
    expect(pages[4]?.nextCursor).toBeNull()

    const merged = mergeScorerAndReportInventoryPages(pages)
    expect(merged.complete).toBe(true)
    expect(merged.asOf).toBe(BASE_TIME + 100)
    expect(merged.totalReportRunsScanned).toBe(3)
    expect(merged.totalReportRunsSkippedAfterAsOfCount).toBe(1)
    expect(merged.totalScoringExecutionsSkippedAfterAsOfCount).toBe(0)
    expect(merged.totalMissingApprovalDigestCount).toBe(1)
    expect(merged.missingApprovalDigestRunIds).toEqual([missingDigestRunId])
    expect(merged.allRunsHaveApprovalDigest).toBe(false)
    expect(merged.reportStatusCounts).toEqual({ building: 1, sealed: 1, failed: 1, stale: 0 })
    expect(merged.totalScoringExecutionsScanned).toBe(5)
    expect(merged.scoringIdentityStatusCounts).toEqual({
      deterministic: 2,
      verified: 2,
      unknown: 0,
      mismatch: 1,
      unverified_legacy: 0,
    })

    const verifiedConfig = merged.configurations.find(c => c.observedIdentityStatus === 'verified')!
    expect(verifiedConfig).toMatchObject({
      scoringKind: 'model',
      requestedModel: 'fixture-model',
      configuredModel: 'fixture-model',
      returnedModel: 'fixture-model-2026',
      verifiedUpstream: 'openrouter-verified-upstream',
      observedUpstream: 'openrouter-verified-upstream',
      count: 2,
      outcomeCounts: { validated: 1, error: 1, pending: 0, refused: 0, reconciliation_required: 0 },
      pins: {
        scorerVersion: 'learn-v2.mastery-scorer.v1',
        parserVersion: 'parser.v1',
        guardVersion: 'guard.v1',
        thresholdVersion: 'threshold.v1',
        thresholdPercent: 80,
        requestSettingsDigest: `sha256:${'c'.repeat(64)}`,
      },
    })

    const mismatchConfig = merged.configurations.find(c => c.observedIdentityStatus === 'mismatch')!
    expect(mismatchConfig.verifiedUpstream).toBeNull()
    expect(mismatchConfig.observedUpstream).toBe('unverified-upstream')

    const deterministicConfig = merged.configurations.find(c => c.scoringKind === 'deterministic')!
    expect(deterministicConfig).toMatchObject({
      count: 2,
      verifiedUpstream: null,
      pins: { engineVersion: 'keyed-scorer.v1', thresholdPercent: 80 },
    })

    // Once the missing run is patched with an indexed approvalDigest, report_runs phase reports allRunsHaveApprovalDigest === true.
    await t.run(ctx => ctx.db.patch(missingDigestRunId, { approvalDigest: `sha256:${'f'.repeat(64)}` }))
    const cleanAuditReportPhase = await t.query(internal.learnV2MeasurementInventory.inventoryScorerAndReportRuns, {
      userId: ownerId,
      limit: 16,
      asOf: BASE_TIME + 100,
    })
    expect(cleanAuditReportPhase.phase).toBe('report_runs')
    expect(cleanAuditReportPhase.reportRuns.complete).toBe(true)
    expect(cleanAuditReportPhase.missingApprovalDigestCount).toBe(0)
    expect(cleanAuditReportPhase.allRunsHaveApprovalDigest).toBe(true)
    expect(cleanAuditReportPhase.complete).toBe(false)
    const cleanAuditScoringPhase = await t.query(internal.learnV2MeasurementInventory.inventoryScorerAndReportRuns, {
      userId: ownerId,
      cursor: cleanAuditReportPhase.nextCursor,
      limit: 16,
      asOf: BASE_TIME + 100,
    })
    expect(cleanAuditScoringPhase.phase).toBe('scoring_executions')
    expect(cleanAuditScoringPhase.complete).toBe(true)
    expect(cleanAuditScoringPhase.nextCursor).toBeNull()
    const mergedClean = mergeScorerAndReportInventoryPages([cleanAuditReportPhase, cleanAuditScoringPhase])
    expect(mergedClean.complete).toBe(true)
    expect(mergedClean.allRunsHaveApprovalDigest).toBe(true)
    expect(mergedClean.totalMissingApprovalDigestCount).toBe(0)

    // Invalid cursors, cross-scope/cross-asOf phase-transition cursors, broken merge chains, and out-of-range page sizes fail closed.
    await expect(t.query(internal.learnV2MeasurementInventory.inventoryScorerAndReportRuns, {
      cursor: 'not-valid-json',
    })).rejects.toThrow(/Invalid inventory continuation cursor/u)
    await expect(t.query(internal.learnV2MeasurementInventory.inventoryScorerAndReportRuns, {
      userId: 'https://auth.example|different-owner',
      cursor: cleanAuditReportPhase.nextCursor,
      asOf: BASE_TIME + 100,
    })).rejects.toThrow(/does not match request scope or asOf/u)
    await expect(t.query(internal.learnV2MeasurementInventory.inventoryScorerAndReportRuns, {
      userId: ownerId,
      cursor: cleanAuditReportPhase.nextCursor,
      asOf: BASE_TIME + 999,
    })).rejects.toThrow(/does not match request scope or asOf/u)
    await expect(t.query(internal.learnV2MeasurementInventory.inventoryScorerAndReportRuns, {
      limit: INVENTORY_LIMITS.maxRunPageSize + 1,
    })).rejects.toThrow(/Inventory page size/u)

    expect(() => mergeScorerAndReportInventoryPages([])).toThrow(/empty/u)
    expect(() => mergeScorerAndReportInventoryPages(pages.slice(1))).toThrow(/initial page/u)
    expect(() => mergeScorerAndReportInventoryPages([pages[0]!, pages[0]!])).toThrow(/broken, duplicate, or out-of-order/u)
    expect(() => mergeScorerAndReportInventoryPages([pages[0]!, pages[2]!])).toThrow(/broken, duplicate, or out-of-order/u)
    expect(() => mergeScorerAndReportInventoryPages([
      pages[0]!,
      { ...pages[1]!, asOf: BASE_TIME + 200 },
    ])).toThrow(/mismatched asOf/u)
    expect(() => mergeScorerAndReportInventoryPages([
      ...pages,
      { ...pages[4]!, pageCursor: 'extra' },
    ])).toThrow(/continues past completion/u)
  })

  test('surfaces frozen snapshot configuredModel drift against scoringBinding.requestedModel on model scorers', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(BASE_TIME)
    const t = convexTest({ schema, modules, transactionLimits: true })
    const ownerId = 'https://auth.example|scorer-drift-owner'

    await t.run(async ctx => {
      const f = await seedMeasurementStorage(ctx, ownerId)
      await ctx.db.patch(f.rows.learnScoringExecutions, {
        frozenConfiguration: {
          digest: `sha256:${'d'.repeat(64)}`,
          snapshot: JSON.stringify({
            requestedModel: 'frozen-snapshot-model-v2',
            components: { requestSettingsDigest: `sha256:${'c'.repeat(64)}` },
          }),
        },
        observedIdentity: {
          status: 'verified',
          requestedScorerModel: 'fixture-model',
          returnedScorerModel: 'fixture-model-2026',
          generationId: 'gen-drift',
          servingProvider: 'openrouter-verified',
          upstreamRequestId: 'up-drift',
          endpoint: 'endpoint.v1',
          revision: 'rev-1',
          fingerprint: 'fp-1',
          observationSource: 'gateway',
          observationVersion: 'obs.v1',
          observedAt: BASE_TIME,
        },
      })
    })

    const phase1 = await t.query(internal.learnV2MeasurementInventory.inventoryScorerAndReportRuns, {
      userId: ownerId,
      asOf: BASE_TIME,
    })
    const phase2 = await t.query(internal.learnV2MeasurementInventory.inventoryScorerAndReportRuns, {
      userId: ownerId,
      cursor: phase1.nextCursor,
      asOf: BASE_TIME,
    })
    assertPayloadFree(phase2, 'scorer snapshot drift page')
    expect(phase2.scoringExecutions.configurations[0]).toMatchObject({
      scoringKind: 'model',
      requestedModel: 'fixture-model',
      configuredModel: 'frozen-snapshot-model-v2',
      returnedModel: 'fixture-model-2026',
    })
  })
})
