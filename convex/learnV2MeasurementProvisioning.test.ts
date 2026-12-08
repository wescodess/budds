/// <reference types="vite/client" />
import { convexTest, type TestConvex } from 'convex-test'
import { anyApi, type ApiFromModules } from 'convex/server'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { api, internal } from './_generated/api'
import type { Id } from './_generated/dataModel'
import schema from './schema'
import * as provisioningModule from './learnV2MeasurementProvisioning'
import {
  LEARN_MEASUREMENT_ATTESTATION_CONTRACT_VERSION,
  LEARN_MEASUREMENT_ATTESTATION_MAX_AGE_MS,
  LEARN_MEASUREMENT_ATTESTATION_OPERATORS,
  LEARN_MEASUREMENT_ATTESTATION_SCAN_LIMIT,
} from './lib/learnV2MeasurementAttestations'
import { requireMeasurementCapability } from './lib/learnV2MeasurementItems'
import { appendLearnMeasurementFact, readLearnMeasurementWatermarkSnapshot } from './lib/learnV2MeasurementFacts'
import { reportRevocationReason, type LearnReportApproval } from './lib/learnV2MeasurementReportAccess'
import { LEARN_MEASUREMENT_CAPABILITIES, LEARN_MEASUREMENT_STORAGE_VERSION } from '../shared/learn-v2-measurement-storage-manifest'
import {
  buildPublishedLearningMeasurementReport,
  LEARN_V2_FIRST_INDEPENDENT_CLAIM_VERSION,
  LEARN_V2_MEASUREMENT_REPORT_CODE_VERSION,
  LEARN_V2_MEASUREMENT_REPORT_QUERY_VERSION,
  LEARN_V2_MEASUREMENT_REPORT_SOURCE_VERSION,
  LEARN_V2_MEASUREMENT_REPORT_VERSION,
} from '../shared/learn-v2-measurement-report'
import { seedMeasurementStorage } from '../tests/fixtures/learn-v2-measurement-storage'
import { computationEpisode, computationInput } from '../tests/fixtures/learn-v2-measurement-computation'

const modules = import.meta.glob('./**/*.ts')
const provisioning = (
  anyApi as unknown as ApiFromModules<{ learnV2MeasurementProvisioning: typeof import('./learnV2MeasurementProvisioning') }>
).learnV2MeasurementProvisioning

const NOW = 1_800_000_000_000
const LEARNER = 'https://auth.example|learner-01'
const OWNER_OPERATOR = 'https://auth.example|owner-operator'
const DESIGNATED_OPERATOR = 'https://auth.example|provisioning-operator'
const DEFAULT_AUTHORIZATION_REF = 'owner-approval.2026-12-03.roster.v1'
const INITIAL_REGISTERED_OPERATOR_COUNT = LEARN_MEASUREMENT_ATTESTATION_OPERATORS.length
const EPOCH_V1 = 'baseline.today.epoch.v1'
const BASIS_V1 = 'learn-v2.prospective-history-basis.v1'
const WATERMARK_V1 = 'learn-v2.coverage-watermark.v1'

function makeAuthority(overrides: Partial<{
  contractVersion: typeof LEARN_MEASUREMENT_ATTESTATION_CONTRACT_VERSION
  operatorPrincipal: string
  operatorRole: 'owner_operator' | 'designated_provisioning_operator'
  authorizationRef: string
  attestedAt: number
}> = {}) {
  return {
    contractVersion: LEARN_MEASUREMENT_ATTESTATION_CONTRACT_VERSION,
    operatorPrincipal: DESIGNATED_OPERATOR,
    operatorRole: 'designated_provisioning_operator' as const,
    authorizationRef: DEFAULT_AUTHORIZATION_REF,
    attestedAt: Date.now(),
    ...overrides,
  }
}

async function setupLearner(options: { entitled?: boolean, tokenIdentifier?: string } = {}) {
  const tokenIdentifier = options.tokenIdentifier ?? LEARNER
  const t = convexTest({ schema, modules, transactionLimits: true })
  const owner = t.withIdentity({ tokenIdentifier, name: 'Learner One', email: 'learner@example.com' })
  await owner.mutation(api.users.upsertUser, {})
  if (options.entitled !== false) {
    await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier, enabled: true })
  }
  return { t, owner, tokenIdentifier }
}

async function seedScopedStructure(
  t: TestConvex<typeof schema>,
  userId: string,
  createdAt: number,
) {
  return await t.run(async ctx => {
    const folderId = await ctx.db.insert('folders', { userId, name: 'PRIVATE-FOLDER-CANARY', documentCount: 0 })
    const learningVoidId = await ctx.db.insert('learningVoids', {
      userId,
      folderId,
      title: 'PRIVATE-VOID-CANARY',
      status: 'active',
      revision: 1,
      createdAt,
      updatedAt: createdAt,
    })
    const blueprintId = await ctx.db.insert('learnBlueprints', { userId, learningVoidId, revision: 1, createdAt })
    const blueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', {
      userId,
      blueprintId,
      learningVoidId,
      revision: 1,
      recordRevision: 1,
      status: 'accepted',
      createdAt,
      updatedAt: createdAt,
    })
    const objectiveId = await ctx.db.insert('learnObjectives', {
      userId,
      blueprintRevisionId,
      order: 0,
      title: 'PRIVATE-OBJECTIVE-CANARY',
      depth: 'working',
    })
    const studyPlanId = await ctx.db.insert('studyPlans', { userId, learningVoidId, revision: 1, createdAt })
    const studyPlanRevisionId = await ctx.db.insert('studyPlanRevisions', {
      userId,
      studyPlanId,
      learningVoidId,
      revision: 1,
      recordRevision: 1,
      status: 'accepted',
      blueprintRevisionId,
      blueprintRecordRevision: 1,
      timezone: 'UTC',
      createdAt,
    })
    return { folderId, learningVoidId, blueprintId, blueprintRevisionId, objectiveId, studyPlanId, studyPlanRevisionId }
  })
}

async function seedCleanWatermarkWithFacts(
  t: TestConvex<typeof schema>,
  userId: string,
  options: { dueWorkThrough?: number | null, factCount?: number } = {},
) {
  const { learningVoidId, blueprintRevisionId, objectiveId } = await seedScopedStructure(t, userId, Date.now())
  const assignmentId = await t.run(async ctx => {
    const now = Date.now()
    return await ctx.db.insert('learnMeasurementAssignments', {
      userId,
      storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
      createdAt: now,
      learningVoidId,
      blueprintRevisionId,
      objectiveId,
      blueprintRecordRevision: 1,
      assessmentContractVersion: 'learn-v2.assessment.v1',
      assessmentContractDigest: `sha256:${'a'.repeat(64)}`,
      depth: 'working',
      evidenceStatus: 'available',
      assignmentKey: `assignment-${userId}`,
      epoch: EPOCH_V1,
      baselineSha: 'b'.repeat(40),
      flow: 'v2_today',
      entryPoint: 'today',
      cohortVersion: 'cohort.v1',
      historyStatus: 'prospectively_unexposed',
      historyBasisVersion: BASIS_V1,
      instrumentationEpoch: EPOCH_V1,
      exclusionReasons: ['protocol_not_frozen'],
      status: 'not_admitted',
      protocolStatus: 'protocol_not_frozen',
      reasonCode: 'protocol_not_frozen',
    })
  })

  const factCount = options.factCount ?? 2
  const snapshot = {
    status: 'not_admitted' as const,
    protocolStatus: 'protocol_not_frozen' as const,
    epoch: EPOCH_V1,
    baselineSha: 'b'.repeat(40),
    cohortVersion: 'cohort.v1',
    flow: 'v2_today' as const,
    entryPoint: 'today',
    depth: 'working' as const,
    familyId: null,
    familyRevision: null,
    familyValidationStatus: 'unknown' as const,
    equivalenceVersion: null,
    responseKind: null,
    scorerConfiguration: null,
    protocolVersion: null,
    enrollmentAt: null,
    timezone: null,
    anchorAt: null,
    anchorKind: null,
    historyStatus: 'prospectively_unexposed' as const,
    allocationOrder: null,
    assignedDay7: false,
    assignedDay30: false,
    sourceCoverage: 'unknown' as const,
  }

  for (let i = 1; i <= factCount; i++) {
    await t.run(async ctx => {
      await appendLearnMeasurementFact(ctx, userId, {
        epoch: EPOCH_V1,
        occurredAt: Date.now() - (factCount - i) * 1000,
        learningVoidId,
        fact: {
          kind: 'enrollment',
          assignmentId,
          recordRevision: i,
          status: 'not_admitted',
          snapshot,
        },
      })
    })
  }

  const watermarkId = await t.run(async ctx => {
    const row = (await ctx.db
      .query('learnMeasurementSourceWatermarks')
      .withIndex('by_userId', q => q.eq('userId', userId))
      .unique())!
    if (options.dueWorkThrough !== undefined) {
      await ctx.db.patch(row._id, { dueWorkThrough: options.dueWorkThrough })
    }
    return row._id
  })

  return { learningVoidId, blueprintRevisionId, objectiveId, assignmentId, watermarkId }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
  vi.stubEnv('LEARN_V2_ENABLED', 'true')
  LEARN_MEASUREMENT_ATTESTATION_OPERATORS.splice(
    0,
    LEARN_MEASUREMENT_ATTESTATION_OPERATORS.length,
    {
      operatorPrincipal: DESIGNATED_OPERATOR,
      operatorRole: 'designated_provisioning_operator',
      authorizationRef: DEFAULT_AUTHORIZATION_REF,
    },
    {
      operatorPrincipal: OWNER_OPERATOR,
      operatorRole: 'owner_operator',
      authorizationRef: DEFAULT_AUTHORIZATION_REF,
    },
  )
})

afterEach(() => {
  LEARN_MEASUREMENT_ATTESTATION_OPERATORS.length = 0
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('Measurement history attestation visibility & capability defaults (#604)', () => {
  test('all measurement capabilities remain default-off and all provisioning endpoints are internal-only', () => {
    expect(Object.values(LEARN_MEASUREMENT_CAPABILITIES).every(flag => flag === false)).toBe(true)
    const exportedEntries = Object.entries(provisioningModule)
    expect(exportedEntries.map(([name]) => name).sort()).toEqual([
      'attestCatalogHistoryCompleteness',
      'attestWatermarkHistoryCoverage',
      'provisionAssessmentCatalog',
      'readMeasurementAttestationState',
      'setLearnerMeasurementCapability',
    ])
    for (const [name, fn] of exportedEntries) {
      expect(typeof fn, name).toBe('function')
      expect(Reflect.get(fn as object, 'isInternal'), `${name} must be internal`).toBe(true)
      expect(Reflect.get(fn as object, 'isPublic'), `${name} must never be public`).not.toBe(true)
    }
  })

  test('invalid authority fails closed with zero DB reads, zero writes, and zero scheduled jobs', async () => {
    const { t, tokenIdentifier } = await setupLearner()
    const badAuthority = makeAuthority({ operatorPrincipal: 'not-a-verified-principal' })

    for (const call of [
      () => t.mutation(async ctx => {
        let error: string | null = null
        try {
          await ctx.runMutation(provisioning.provisionAssessmentCatalog, {
            tokenIdentifier,
            authority: badAuthority,
            instrumentationEpoch: EPOCH_V1,
            historyBasisVersion: BASIS_V1,
            historyCoverageWatermark: WATERMARK_V1,
            measurementCapability: { enabled: false },
          })
        } catch (err) {
          error = err instanceof Error ? err.message : String(err)
        }
        return { error, metrics: await ctx.meta.getTransactionMetrics() }
      }),
      () => t.mutation(async ctx => {
        let error: string | null = null
        try {
          await ctx.runMutation(provisioning.setLearnerMeasurementCapability, {
            tokenIdentifier,
            authority: badAuthority,
            enabled: false,
            expectedCatalogRevision: 1,
          })
        } catch (err) {
          error = err instanceof Error ? err.message : String(err)
        }
        return { error, metrics: await ctx.meta.getTransactionMetrics() }
      }),
      () => t.mutation(async ctx => {
        let error: string | null = null
        try {
          await ctx.runMutation(provisioning.attestCatalogHistoryCompleteness, {
            tokenIdentifier,
            authority: badAuthority,
            historyCompleteness: 'unknown',
            expectedCatalogRevision: 1,
            reasonCode: 'drift_detected',
          })
        } catch (err) {
          error = err instanceof Error ? err.message : String(err)
        }
        return { error, metrics: await ctx.meta.getTransactionMetrics() }
      }),
      () => t.mutation(async ctx => {
        let error: string | null = null
        try {
          await ctx.runMutation(provisioning.attestWatermarkHistoryCoverage, {
            tokenIdentifier,
            authority: badAuthority,
            historyCoverage: 'unknown',
            expectedSequence: 1,
            expectedSourceVersion: LEARN_V2_MEASUREMENT_REPORT_SOURCE_VERSION,
            reasonCode: 'drift_detected',
          })
        } catch (err) {
          error = err instanceof Error ? err.message : String(err)
        }
        return { error, metrics: await ctx.meta.getTransactionMetrics() }
      }),
    ]) {
      const { error, metrics } = await call()
      expect(error).toBe('invalid_operator_principal')
      expect(metrics.databaseQueries.used).toBe(0)
      expect(metrics.documentsRead.used).toBe(0)
      expect(metrics.documentsWritten.used).toBe(0)
      expect(metrics.functionsScheduled.used).toBe(0)
    }
  })

  test('default empty operator registry rejects all mutations and spoofed owner_operator self-attestation with zero DB reads', async () => {
    expect(INITIAL_REGISTERED_OPERATOR_COUNT).toBe(0)
    const { t, tokenIdentifier } = await setupLearner()

    // Clear synthetic test operators to verify production default-empty fail-closed behavior.
    LEARN_MEASUREMENT_ATTESTATION_OPERATORS.length = 0

    for (const authority of [
      makeAuthority(),
      makeAuthority({ operatorPrincipal: tokenIdentifier, operatorRole: 'owner_operator' }),
      makeAuthority({ operatorPrincipal: OWNER_OPERATOR, operatorRole: 'owner_operator' }),
    ]) {
      for (const call of [
        () => t.mutation(async ctx => {
          let error: string | null = null
          try {
            await ctx.runMutation(provisioning.provisionAssessmentCatalog, {
              tokenIdentifier,
              authority,
              instrumentationEpoch: EPOCH_V1,
              historyBasisVersion: BASIS_V1,
              historyCoverageWatermark: WATERMARK_V1,
              measurementCapability: { enabled: false },
            })
          } catch (err) {
            error = err instanceof Error ? err.message : String(err)
          }
          return { error, metrics: await ctx.meta.getTransactionMetrics() }
        }),
        () => t.mutation(async ctx => {
          let error: string | null = null
          try {
            await ctx.runMutation(provisioning.setLearnerMeasurementCapability, {
              tokenIdentifier,
              authority,
              enabled: false,
              expectedCatalogRevision: 1,
            })
          } catch (err) {
            error = err instanceof Error ? err.message : String(err)
          }
          return { error, metrics: await ctx.meta.getTransactionMetrics() }
        }),
        () => t.mutation(async ctx => {
          let error: string | null = null
          try {
            await ctx.runMutation(provisioning.attestCatalogHistoryCompleteness, {
              tokenIdentifier,
              authority,
              historyCompleteness: 'unknown',
              expectedCatalogRevision: 1,
              reasonCode: 'drift_detected',
            })
          } catch (err) {
            error = err instanceof Error ? err.message : String(err)
          }
          return { error, metrics: await ctx.meta.getTransactionMetrics() }
        }),
        () => t.mutation(async ctx => {
          let error: string | null = null
          try {
            await ctx.runMutation(provisioning.attestWatermarkHistoryCoverage, {
              tokenIdentifier,
              authority,
              historyCoverage: 'unknown',
              expectedSequence: 1,
              expectedSourceVersion: LEARN_V2_MEASUREMENT_REPORT_SOURCE_VERSION,
              reasonCode: 'drift_detected',
            })
          } catch (err) {
            error = err instanceof Error ? err.message : String(err)
          }
          return { error, metrics: await ctx.meta.getTransactionMetrics() }
        }),
      ]) {
        const { error, metrics } = await call()
        expect(error).toBe('operator_not_authorized')
        expect(metrics.databaseQueries.used).toBe(0)
        expect(metrics.documentsRead.used).toBe(0)
        expect(metrics.documentsWritten.used).toBe(0)
        expect(metrics.functionsScheduled.used).toBe(0)
      }
    }

    // Mismatched role or authorizationRef for a registered operator also rejects with zero DB reads.
    LEARN_MEASUREMENT_ATTESTATION_OPERATORS.push({
      operatorPrincipal: DESIGNATED_OPERATOR,
      operatorRole: 'designated_provisioning_operator',
      authorizationRef: DEFAULT_AUTHORIZATION_REF,
    })
    for (const badAuthority of [
      makeAuthority({ operatorPrincipal: DESIGNATED_OPERATOR, operatorRole: 'owner_operator' }),
      makeAuthority({ operatorPrincipal: DESIGNATED_OPERATOR, authorizationRef: 'owner-approval.other.v2' }),
    ]) {
      const outcome = await t.mutation(async ctx => {
        let error: string | null = null
        try {
          await ctx.runMutation(provisioning.provisionAssessmentCatalog, {
            tokenIdentifier,
            authority: badAuthority,
            instrumentationEpoch: EPOCH_V1,
            historyBasisVersion: BASIS_V1,
            historyCoverageWatermark: WATERMARK_V1,
            measurementCapability: { enabled: false },
          })
        } catch (err) {
          error = err instanceof Error ? err.message : String(err)
        }
        return { error, metrics: await ctx.meta.getTransactionMetrics() }
      })
      expect(outcome.error).toBe('operator_not_authorized')
      expect(outcome.metrics.databaseQueries.used).toBe(0)
      expect(outcome.metrics.documentsRead.used).toBe(0)
      expect(outcome.metrics.documentsWritten.used).toBe(0)
    }
  })

  test('rejects malformed principals (non-ASCII, control chars, invalid URLs, extra pipes) and case-insensitive unknown provenance tokens with zero DB reads', async () => {
    const { t, tokenIdentifier } = await setupLearner()

    for (const badPrincipal of [
      'https://auth.example\u200B|learner-01',
      'https://auth.example\u0007|learner-01',
      'https://auth.example|learner\u0000',
      'https://auth.example|leärner',
      'https:///path|learner-01',
      'https://\\path|learner-01',
      'https://:443|learner-01',
      'https://[invalid|learner-01',
      'https://auth.example|a|b',
      'https://user:pass@auth.example|learner-01',
      'https://user@auth.example|learner-01',
      'https://@auth.example|learner-01',
      'https://auth.example?foo=bar|learner-01',
      'https://auth.example?|learner-01',
      'https://auth.example#frag|learner-01',
      'https://auth.example#|learner-01',
    ]) {
      const outcome = await t.mutation(async ctx => {
        let error: string | null = null
        try {
          await ctx.runMutation(provisioning.provisionAssessmentCatalog, {
            tokenIdentifier,
            authority: makeAuthority({ operatorPrincipal: badPrincipal }),
            instrumentationEpoch: EPOCH_V1,
            historyBasisVersion: BASIS_V1,
            historyCoverageWatermark: WATERMARK_V1,
            measurementCapability: { enabled: false },
          })
        } catch (err) {
          error = err instanceof Error ? err.message : String(err)
        }
        return { error, metrics: await ctx.meta.getTransactionMetrics() }
      })
      expect(outcome.error, badPrincipal).toBe('invalid_operator_principal')
      expect(outcome.metrics.databaseQueries.used).toBe(0)
      expect(outcome.metrics.documentsRead.used).toBe(0)

      await expect(t.query(provisioning.readMeasurementAttestationState, {
        tokenIdentifier: badPrincipal,
      })).rejects.toThrow('invalid_token_identifier')
    }

    for (const unknownToken of ['unknown', 'UNKNOWN', 'Unknown', 'UnKnOwN']) {
      for (const [args, expectedError] of [
        [{ instrumentationEpoch: unknownToken, historyBasisVersion: BASIS_V1, historyCoverageWatermark: WATERMARK_V1, authority: makeAuthority() }, 'invalid_instrumentation_epoch'],
        [{ instrumentationEpoch: EPOCH_V1, historyBasisVersion: unknownToken, historyCoverageWatermark: WATERMARK_V1, authority: makeAuthority() }, 'invalid_history_basis_version'],
        [{ instrumentationEpoch: EPOCH_V1, historyBasisVersion: BASIS_V1, historyCoverageWatermark: unknownToken, authority: makeAuthority() }, 'invalid_history_coverage_watermark'],
        [{ instrumentationEpoch: EPOCH_V1, historyBasisVersion: BASIS_V1, historyCoverageWatermark: WATERMARK_V1, authority: makeAuthority({ authorizationRef: unknownToken }) }, 'invalid_authorization_ref'],
      ] as const) {
        const outcome = await t.mutation(async ctx => {
          let error: string | null = null
          try {
            await ctx.runMutation(provisioning.provisionAssessmentCatalog, {
              tokenIdentifier,
              authority: args.authority,
              instrumentationEpoch: args.instrumentationEpoch,
              historyBasisVersion: args.historyBasisVersion,
              historyCoverageWatermark: args.historyCoverageWatermark,
              measurementCapability: { enabled: false },
            })
          } catch (err) {
            error = err instanceof Error ? err.message : String(err)
          }
          return { error, metrics: await ctx.meta.getTransactionMetrics() }
        })
        expect(outcome.error, `${unknownToken} -> ${expectedError}`).toBe(expectedError)
        expect(outcome.metrics.databaseQueries.used).toBe(0)
        expect(outcome.metrics.documentsRead.used).toBe(0)
      }
    }
  })
})

describe('Catalog provisioning and per-learner measurementCapability enablement', () => {
  test('provisionAssessmentCatalog defaults historyCompleteness to unknown and never enables watermark coverage', async () => {
    const { t, tokenIdentifier } = await setupLearner()

    const created = await t.mutation(provisioning.provisionAssessmentCatalog, {
      tokenIdentifier,
      authority: makeAuthority(),
      instrumentationEpoch: EPOCH_V1,
      historyBasisVersion: BASIS_V1,
      historyCoverageWatermark: WATERMARK_V1,
      measurementCapability: { enabled: true },
    })

    expect(created).toMatchObject({
      contractVersion: LEARN_MEASUREMENT_ATTESTATION_CONTRACT_VERSION,
      status: 'created',
      catalogRevision: 1,
      instrumentationEpoch: EPOCH_V1,
      historyCompleteness: 'unknown',
      historyBasisVersion: BASIS_V1,
      historyCoverageWatermark: WATERMARK_V1,
      measurementCapability: { enabled: true },
      createdAt: NOW,
      evidenceDigest: null,
    })

    // Downsteam admission guard still refuses because historyCompleteness is 'unknown'.
    await expect(t.run(ctx => requireMeasurementCapability(ctx, tokenIdentifier))).rejects.toThrow('unknown_history')

    // Zero watermark rows were created or modified.
    const watermarks = await t.run(ctx =>
      ctx.db.query('learnMeasurementSourceWatermarks').withIndex('by_userId', q => q.eq('userId', tokenIdentifier)).take(2),
    )
    expect(watermarks).toEqual([])
  })

  test('setLearnerMeasurementCapability enables/disables capability without implying prospective_complete or watermark complete', async () => {
    const { t, tokenIdentifier } = await setupLearner()
    await seedCleanWatermarkWithFacts(t, tokenIdentifier, { dueWorkThrough: NOW })

    const created = await t.mutation(provisioning.provisionAssessmentCatalog, {
      tokenIdentifier,
      authority: makeAuthority(),
      instrumentationEpoch: EPOCH_V1,
      historyBasisVersion: BASIS_V1,
      historyCoverageWatermark: WATERMARK_V1,
      measurementCapability: { enabled: false },
    })
    expect(created.catalogRevision).toBe(1)
    expect(created.measurementCapability).toEqual({ enabled: false })
    expect(created.historyCompleteness).toBe('unknown')

    const enabled = await t.mutation(provisioning.setLearnerMeasurementCapability, {
      tokenIdentifier,
      authority: makeAuthority(),
      enabled: true,
      expectedCatalogRevision: 1,
      reasonCode: 'roster_enable',
    })
    expect(enabled).toMatchObject({
      status: 'updated',
      catalogRevision: 2,
      historyCompleteness: 'unknown',
      measurementCapability: { enabled: true },
    })

    // Watermark remains conservatively 'unknown'.
    const state = await t.query(provisioning.readMeasurementAttestationState, { tokenIdentifier })
    expect(state.catalog.historyCompleteness).toBe('unknown')
    expect(state.catalog.measurementCapabilityEnabled).toBe(true)
    expect(state.watermark.historyCoverage).toBe('unknown')

    // Idempotent replay produces zero writes and no revision churn.
    const replay = await t.mutation(async ctx => ({
      result: await ctx.runMutation(provisioning.setLearnerMeasurementCapability, {
        tokenIdentifier,
        authority: makeAuthority(),
        enabled: true,
        expectedCatalogRevision: 2,
      }),
      metrics: await ctx.meta.getTransactionMetrics(),
    }))
    expect(replay.result.status).toBe('unchanged')
    expect(replay.result.catalogRevision).toBe(2)
    expect(replay.metrics.documentsWritten.used).toBe(0)

    // Disabling works even after Learn V2 cohort entitlement is revoked.
    await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier, enabled: false })
    const disabled = await t.mutation(provisioning.setLearnerMeasurementCapability, {
      tokenIdentifier,
      authority: makeAuthority(),
      enabled: false,
      expectedCatalogRevision: 2,
      reasonCode: 'rollback_pause',
    })
    expect(disabled).toMatchObject({
      status: 'updated',
      catalogRevision: 3,
      measurementCapability: { enabled: false },
    })

    // Re-enabling without Learn V2 entitlement is denied.
    await expect(t.mutation(provisioning.setLearnerMeasurementCapability, {
      tokenIdentifier,
      authority: makeAuthority(),
      enabled: true,
      expectedCatalogRevision: 3,
    })).rejects.toThrow('learn_v2_entitlement_required')
  })

  test('catalog provisioning supports idempotent replay, rejects stale revisions, and resets prospective_complete on basis rotation', async () => {
    const { t, tokenIdentifier } = await setupLearner()

    const first = await t.mutation(provisioning.provisionAssessmentCatalog, {
      tokenIdentifier,
      authority: makeAuthority(),
      instrumentationEpoch: EPOCH_V1,
      historyBasisVersion: BASIS_V1,
      historyCoverageWatermark: WATERMARK_V1,
      measurementCapability: { enabled: true },
    })
    expect(first.status).toBe('created')
    expect(first.catalogRevision).toBe(1)

    // Replaying initial creation without expectedCatalogRevision is a zero-write no-op.
    const initialReplay = await t.mutation(async ctx => ({
      result: await ctx.runMutation(provisioning.provisionAssessmentCatalog, {
        tokenIdentifier,
        authority: makeAuthority(),
        instrumentationEpoch: EPOCH_V1,
        historyBasisVersion: BASIS_V1,
        historyCoverageWatermark: WATERMARK_V1,
        measurementCapability: { enabled: true },
      }),
      metrics: await ctx.meta.getTransactionMetrics(),
    }))
    expect(initialReplay.result.status).toBe('unchanged')
    expect(initialReplay.result.catalogRevision).toBe(1)
    expect(initialReplay.metrics.documentsWritten.used).toBe(0)

    // Replaying with exact expectedCatalogRevision is also a zero-write no-op.
    const exactReplay = await t.mutation(async ctx => ({
      result: await ctx.runMutation(provisioning.provisionAssessmentCatalog, {
        tokenIdentifier,
        authority: makeAuthority(),
        instrumentationEpoch: EPOCH_V1,
        historyBasisVersion: BASIS_V1,
        historyCoverageWatermark: WATERMARK_V1,
        measurementCapability: { enabled: true },
        expectedCatalogRevision: 1,
      }),
      metrics: await ctx.meta.getTransactionMetrics(),
    }))
    expect(exactReplay.result.status).toBe('unchanged')
    expect(exactReplay.result.catalogRevision).toBe(1)
    expect(exactReplay.metrics.documentsWritten.used).toBe(0)

    // Attest prospective_complete first (rev 1 -> 2).
    const beforeAttest = await t.query(provisioning.readMeasurementAttestationState, { tokenIdentifier })
    const attested = await t.mutation(provisioning.attestCatalogHistoryCompleteness, {
      tokenIdentifier,
      authority: makeAuthority(),
      historyCompleteness: 'prospective_complete',
      expectedCatalogRevision: 1,
      evidence: {
        scope: 'owner_prospective_history',
        instrumentationEpoch: EPOCH_V1,
        historyBasisVersion: BASIS_V1,
        historyCoverageWatermark: WATERMARK_V1,
        prospectiveCutoffAt: NOW,
        evidenceDigest: beforeAttest.catalog.prospectiveAudit!.evidenceDigest,
        auditBasis: {
          mode: 'prospective_only',
          backfillClaimed: false,
          emptyCatalogAssumedClean: false,
        },
      },
    })
    expect(attested.catalogRevision).toBe(2)
    expect(attested.historyCompleteness).toBe('prospective_complete')

    // Stale expectedCatalogRevision is rejected.
    await expect(t.mutation(provisioning.provisionAssessmentCatalog, {
      tokenIdentifier,
      authority: makeAuthority(),
      instrumentationEpoch: 'baseline.today.epoch.v2',
      historyBasisVersion: BASIS_V1,
      historyCoverageWatermark: WATERMARK_V1,
      measurementCapability: { enabled: true },
      expectedCatalogRevision: 1,
    })).rejects.toThrow('catalog_revision_conflict')

    // Rotating instrumentationEpoch automatically resets historyCompleteness back to 'unknown'.
    const rotated = await t.mutation(provisioning.provisionAssessmentCatalog, {
      tokenIdentifier,
      authority: makeAuthority(),
      instrumentationEpoch: 'baseline.today.epoch.v2',
      historyBasisVersion: BASIS_V1,
      historyCoverageWatermark: WATERMARK_V1,
      measurementCapability: { enabled: true },
      expectedCatalogRevision: 2,
    })
    expect(rotated).toMatchObject({
      status: 'updated',
      catalogRevision: 3,
      instrumentationEpoch: 'baseline.today.epoch.v2',
      historyCompleteness: 'unknown',
    })
  })
})

describe('Strict independence between catalog completeness and report watermark coverage', () => {
  test('attesting catalog prospective_complete keeps watermark unknown and reports retain null all-eligible bounds; attesting watermark complete leaves catalog unknown', async () => {
    const { t, tokenIdentifier } = await setupLearner()
    const seeded = await seedCleanWatermarkWithFacts(t, tokenIdentifier, { dueWorkThrough: NOW })

    // 1. Provision catalog -> starts unknown.
    await t.mutation(provisioning.provisionAssessmentCatalog, {
      tokenIdentifier,
      authority: makeAuthority(),
      instrumentationEpoch: EPOCH_V1,
      historyBasisVersion: BASIS_V1,
      historyCoverageWatermark: WATERMARK_V1,
      measurementCapability: { enabled: true },
    })

    // 2. Attest watermark 'complete' FIRST while catalog is STILL 'unknown'.
    const stateBeforeWatermark = await t.query(provisioning.readMeasurementAttestationState, { tokenIdentifier })
    expect(stateBeforeWatermark.catalog.historyCompleteness).toBe('unknown')
    expect(stateBeforeWatermark.watermark.historyCoverage).toBe('unknown')
    expect(stateBeforeWatermark.watermark.coverageAudit?.eligibleForComplete).toBe(true)

    const wmAttested = await t.mutation(provisioning.attestWatermarkHistoryCoverage, {
      tokenIdentifier,
      authority: makeAuthority(),
      historyCoverage: 'complete',
      expectedSequence: stateBeforeWatermark.watermark.sequence!,
      expectedSourceVersion: LEARN_V2_MEASUREMENT_REPORT_SOURCE_VERSION,
      evidence: {
        scope: 'owner_report_watermark_coverage',
        expectedDueWorkThrough: NOW,
        evidenceDigest: stateBeforeWatermark.watermark.coverageAudit!.evidenceDigest,
        auditBasis: { mode: 'prospective_source_verified', backfillClaimed: false },
      },
    })
    expect(wmAttested).toMatchObject({ status: 'updated', historyCoverage: 'complete' })

    // Catalog MUST remain 'unknown' at revision 1!
    const stateAfterWatermark = await t.query(provisioning.readMeasurementAttestationState, { tokenIdentifier })
    expect(stateAfterWatermark.catalog.historyCompleteness).toBe('unknown')
    expect(stateAfterWatermark.catalog.catalogRevision).toBe(1)
    await expect(t.run(ctx => requireMeasurementCapability(ctx, tokenIdentifier))).rejects.toThrow('unknown_history')

    // 3. Downgrade watermark back to 'unknown', then attest catalog 'prospective_complete'.
    const wmDowngraded = await t.mutation(provisioning.attestWatermarkHistoryCoverage, {
      tokenIdentifier,
      authority: makeAuthority(),
      historyCoverage: 'unknown',
      expectedSequence: wmAttested.sequence,
      expectedSourceVersion: LEARN_V2_MEASUREMENT_REPORT_SOURCE_VERSION,
      reasonCode: 'coverage_hold_test',
    })
    expect(wmDowngraded).toMatchObject({ status: 'updated', historyCoverage: 'unknown' })

    // Clear the pre-existing test-seeded session/assignment is clean (no sessions/exposures created before catalog).
    const stateBeforeCatalog = await t.query(provisioning.readMeasurementAttestationState, { tokenIdentifier })
    expect(stateBeforeCatalog.catalog.prospectiveAudit?.eligibleForProspectiveComplete).toBe(true)

    const catalogAttested = await t.mutation(provisioning.attestCatalogHistoryCompleteness, {
      tokenIdentifier,
      authority: makeAuthority(),
      historyCompleteness: 'prospective_complete',
      expectedCatalogRevision: 1,
      evidence: {
        scope: 'owner_prospective_history',
        instrumentationEpoch: EPOCH_V1,
        historyBasisVersion: BASIS_V1,
        historyCoverageWatermark: WATERMARK_V1,
        prospectiveCutoffAt: NOW,
        evidenceDigest: stateBeforeCatalog.catalog.prospectiveAudit!.evidenceDigest,
        auditBasis: {
          mode: 'prospective_only',
          backfillClaimed: false,
          emptyCatalogAssumedClean: false,
        },
      },
    })
    expect(catalogAttested).toMatchObject({
      status: 'updated',
      catalogRevision: 2,
      historyCompleteness: 'prospective_complete',
    })

    // Catalog now satisfies requireMeasurementCapability, while watermark STAYS 'unknown'.
    const liveCatalog = await t.run(ctx => requireMeasurementCapability(ctx, tokenIdentifier))
    expect(liveCatalog.historyCompleteness).toBe('prospective_complete')
    const stateAfterCatalog = await t.query(provisioning.readMeasurementAttestationState, { tokenIdentifier })
    expect(stateAfterCatalog.watermark.historyCoverage).toBe('unknown')

    // 4. Prove report computation retains unknown sourceCoverage and null all-eligible bounds
    // while watermark is unknown, and flips to complete bounds ONLY after explicit watermark attestation.
    const runId = '000000000000000000000001learnMeasurementReportRuns' as Id<'learnMeasurementReportRuns'>
    const watermarkSnapshotUnknown = await t.run(ctx =>
      readLearnMeasurementWatermarkSnapshot(ctx, tokenIdentifier, runId),
    )
    expect(watermarkSnapshotUnknown.historyCoverage).toBe('unknown')

    const makeCohortInput = async (coverage: 'unknown' | 'complete') => {
      const episodes = await Promise.all(
        [1, 2, 3, 4, 5].map(index => computationEpisode(index, { cold: 40, delayed: 80 })),
      )
      const rows = [
        ...episodes.map(entry => ({
          ...entry.watermark,
          historyCoverage: coverage,
          legacyIndependentAudit: coverage === 'unknown'
            ? { sourceCoverage: 'unknown' as const, unknownCount: null }
            : entry.watermark.legacyIndependentAudit,
        })),
        ...episodes.map(entry => ({
          ...entry.episode,
          assignment: { ...entry.episode.assignment, sourceCoverage: coverage },
        })),
      ]
      return await computationInput(rows)
    }

    const unknownReport = await buildPublishedLearningMeasurementReport(
      await makeCohortInput('unknown'),
      { excludedPopulations: [], syntheticEvidence: false },
    )
    const unknownVlgCells = unknownReport.pages
      .flatMap(page => page.cells)
      .filter(cell => cell.metric === 'verified_learning_gain.v1' && cell.horizonDays === 7 && cell.stratum.startingBand === 'all')
    expect(unknownVlgCells.length).toBeGreaterThan(0)
    for (const cell of unknownVlgCells) {
      expect(cell.populationState).toBe('unknown')
      expect(cell.allEligibleValue).toBeNull()
      expect(cell.missingOutcomeBounds).toBeNull()
    }

    // Now explicitly attest watermark coverage complete (re-read state first).
    const beforeFinalWm = await t.query(provisioning.readMeasurementAttestationState, { tokenIdentifier })
    const finalWm = await t.mutation(provisioning.attestWatermarkHistoryCoverage, {
      tokenIdentifier,
      authority: makeAuthority(),
      historyCoverage: 'complete',
      expectedSequence: beforeFinalWm.watermark.sequence!,
      expectedSourceVersion: LEARN_V2_MEASUREMENT_REPORT_SOURCE_VERSION,
      evidence: {
        scope: 'owner_report_watermark_coverage',
        expectedDueWorkThrough: NOW,
        evidenceDigest: beforeFinalWm.watermark.coverageAudit!.evidenceDigest,
        auditBasis: { mode: 'prospective_source_verified', backfillClaimed: false },
      },
    })
    expect(finalWm.historyCoverage).toBe('complete')

    const watermarkSnapshotComplete = await t.run(ctx =>
      readLearnMeasurementWatermarkSnapshot(ctx, tokenIdentifier, runId),
    )
    expect(watermarkSnapshotComplete.historyCoverage).toBe('complete')

    const completeReport = await buildPublishedLearningMeasurementReport(
      await makeCohortInput('complete'),
      { excludedPopulations: [], syntheticEvidence: false },
    )
    const completeVlgCells = completeReport.pages
      .flatMap(page => page.cells)
      .filter(cell => cell.metric === 'verified_learning_gain.v1' && cell.horizonDays === 7 && cell.stratum.startingBand === 'all')
    expect(completeVlgCells.length).toBeGreaterThan(0)
    for (const cell of completeVlgCells) {
      expect(cell.populationState).toBe('known')
      expect(cell.allEligibleValue).not.toBeNull()
      expect(cell.missingOutcomeBounds).not.toBeNull()
    }
    expect(seeded.watermarkId).toBe(finalWm.watermarkId)
  })
})

describe('Rejection of unsupported catalog history completeness claims (#364 & #604)', () => {
  test('rejects missing/invalid basis, mismatched epoch/watermark, invalid cutoff, drifted digest, and stale revision', async () => {
    const { t, tokenIdentifier } = await setupLearner()
    await t.mutation(provisioning.provisionAssessmentCatalog, {
      tokenIdentifier,
      authority: makeAuthority(),
      instrumentationEpoch: EPOCH_V1,
      historyBasisVersion: BASIS_V1,
      historyCoverageWatermark: WATERMARK_V1,
      measurementCapability: { enabled: true },
    })
    const state = await t.query(provisioning.readMeasurementAttestationState, { tokenIdentifier })
    const validEvidence = {
      scope: 'owner_prospective_history' as const,
      instrumentationEpoch: EPOCH_V1,
      historyBasisVersion: BASIS_V1,
      historyCoverageWatermark: WATERMARK_V1,
      prospectiveCutoffAt: NOW,
      evidenceDigest: state.catalog.prospectiveAudit!.evidenceDigest,
      auditBasis: {
        mode: 'prospective_only' as const,
        backfillClaimed: false as const,
        emptyCatalogAssumedClean: false as const,
      },
    }

    // Missing evidence
    await expect(t.mutation(provisioning.attestCatalogHistoryCompleteness, {
      tokenIdentifier,
      authority: makeAuthority(),
      historyCompleteness: 'prospective_complete',
      expectedCatalogRevision: 1,
    })).rejects.toThrow('evidence_basis_required')

    // Invalid evidenceDigest format
    await expect(t.mutation(provisioning.attestCatalogHistoryCompleteness, {
      tokenIdentifier,
      authority: makeAuthority(),
      historyCompleteness: 'prospective_complete',
      expectedCatalogRevision: 1,
      evidence: { ...validEvidence, evidenceDigest: 'not-a-digest' },
    })).rejects.toThrow('invalid_evidence_digest')

    // Wrong evidenceDigest (does not match live audit)
    await expect(t.mutation(provisioning.attestCatalogHistoryCompleteness, {
      tokenIdentifier,
      authority: makeAuthority(),
      historyCompleteness: 'prospective_complete',
      expectedCatalogRevision: 1,
      evidence: { ...validEvidence, evidenceDigest: `sha256:${'0'.repeat(64)}` },
    })).rejects.toThrow('evidence_digest_mismatch')

    // Mismatched instrumentationEpoch
    await expect(t.mutation(provisioning.attestCatalogHistoryCompleteness, {
      tokenIdentifier,
      authority: makeAuthority(),
      historyCompleteness: 'prospective_complete',
      expectedCatalogRevision: 1,
      evidence: { ...validEvidence, instrumentationEpoch: 'other.epoch.v9' },
    })).rejects.toThrow('catalog_basis_mismatch')

    // Cutoff before catalog creation
    await expect(t.mutation(provisioning.attestCatalogHistoryCompleteness, {
      tokenIdentifier,
      authority: makeAuthority(),
      historyCompleteness: 'prospective_complete',
      expectedCatalogRevision: 1,
      evidence: { ...validEvidence, prospectiveCutoffAt: NOW - 1 },
    })).rejects.toThrow('invalid_prospective_cutoff')

    // Stale expectedCatalogRevision
    await expect(t.mutation(provisioning.attestCatalogHistoryCompleteness, {
      tokenIdentifier,
      authority: makeAuthority(),
      historyCompleteness: 'prospective_complete',
      expectedCatalogRevision: 0,
      evidence: validEvidence,
    })).rejects.toThrow('catalog_revision_conflict')

    // Catalog stays conservatively 'unknown'.
    const after = await t.query(provisioning.readMeasurementAttestationState, { tokenIdentifier })
    expect(after.catalog.historyCompleteness).toBe('unknown')
    expect(after.catalog.catalogRevision).toBe(1)
  })

  test.each([
    ['active pilot retirement on user', 'catalog_pilot_retiring'],
    ['ambiguous exposure (unknown)', 'ambiguous_prior_exposure'],
    ['ambiguous exposure (possible)', 'ambiguous_prior_exposure'],
    ['pre-catalog exposure', 'pre_catalog_exposure_present'],
    ['exposure with createdAt before catalog', 'pre_catalog_exposure_present'],
    ['exposure with _creationTime before catalog', 'pre_catalog_exposure_present'],
    ['unidentified imported exposure', 'unidentified_imported_exposure'],
    ['imported exposure missing observedAt', 'ambiguous_prior_exposure'],
    ['unidentified non-denied exposure', 'unidentified_prior_exposure'],
    ['mismatched denied-help status on teaching exposure', 'unidentified_prior_exposure'],
    ['mismatched denied-help purpose with granted status', 'unidentified_prior_exposure'],
    ['pre-catalog pilot stimulus exposure', 'pre_catalog_pilot_stimulus_exposure_present'],
    ['retired pilot stimulus exposure tombstone', 'retired_pilot_stimulus_exposure_present'],
    ['pilot stimulus exposure scan overflow (>64)', 'pilot_stimulus_history_overflow'],
    ['pre-catalog assessment case', 'pre_catalog_case_present'],
    ['assessment case with _creationTime before catalog', 'pre_catalog_case_present'],
    ['unclassified assessment case', 'unclassified_assessment_case'],
    ['legacy pre-catalog ready session', 'legacy_prior_session_present'],
    ['post-catalog uninstrumented started session', 'uninstrumented_prior_session_present'],
    ['post-catalog uninstrumented ready session', 'uninstrumented_prior_session_present'],
    ['post-catalog uninstrumented cancelled session', 'uninstrumented_prior_session_present'],
    ['post-catalog uninstrumented blocked session', 'uninstrumented_prior_session_present'],
    ['post-catalog uninstrumented needs_reschedule session', 'uninstrumented_prior_session_present'],
    ['post-catalog planned session with hint used', 'uninstrumented_prior_session_present'],
    ['post-catalog planned session with answer revealed', 'uninstrumented_prior_session_present'],
    ['post-catalog started session with only denied-help exposure', 'uninstrumented_prior_session_present'],
    ['pre-catalog thread activity', 'pre_catalog_thread_activity_present'],
    ['post-catalog uninstrumented started thread activity', 'uninstrumented_prior_thread_activity_present'],
    ['post-catalog uninstrumented eligible thread activity', 'uninstrumented_prior_thread_activity_present'],
    ['post-catalog uninstrumented blocked thread activity', 'uninstrumented_prior_thread_activity_present'],
    ['post-catalog uninstrumented replaced thread activity', 'uninstrumented_prior_thread_activity_present'],
    ['thread activity scan overflow (>64)', 'thread_activity_history_overflow'],
    ['legacy unsealed mastery attempt', 'legacy_prior_attempt_present'],
    ['sealed mastery attempt with _creationTime before catalog', 'legacy_prior_attempt_present'],
    ['pre-catalog response slot', 'pre_catalog_response_slot_present'],
    ['response slot scan overflow (>64)', 'response_slot_history_overflow'],
    ['pre-catalog response', 'pre_catalog_response_present'],
    ['response with createdAt before catalog', 'pre_catalog_response_present'],
    ['response with _creationTime before catalog', 'pre_catalog_response_present'],
    ['pre-catalog assessment opportunity', 'pre_catalog_opportunity_present'],
    ['opportunity scan overflow (>64)', 'opportunity_history_overflow'],
    ['exposure scan overflow (>64)', 'exposure_history_overflow'],
  ] as const)('rejects prospective_complete when live owner state has %s', async (scenario, expectedError) => {
    const { t, tokenIdentifier } = await setupLearner()

    // Seed pre-catalog records BEFORE catalog creation when testing pre-catalog _creationTime scenarios.
    const preCatalogAdvanceMs = 10_000
    if (scenario === 'legacy pre-catalog ready session') {
      const { studyPlanRevisionId, objectiveId } = await seedScopedStructure(t, tokenIdentifier, NOW - 10_000)
      await t.run(async ctx => {
        await ctx.db.insert('studySessions', {
          userId: tokenIdentifier,
          studyPlanRevisionId,
          primaryObjectiveId: objectiveId,
          status: 'ready',
          revision: 1,
          scheduledStartAt: NOW - 5_000,
        })
      })
      vi.setSystemTime(NOW + preCatalogAdvanceMs)
    } else if (scenario === 'pre-catalog pilot stimulus exposure') {
      await t.run(async ctx => {
        await ctx.db.insert('learnPilotStimulusExposures', {
          userId: tokenIdentifier,
          stimulusHash: `sha256:${'9'.repeat(64)}`,
        })
      })
      vi.setSystemTime(NOW + preCatalogAdvanceMs)
    } else if (scenario === 'exposure with _creationTime before catalog') {
      const futureCatalogTime = NOW + preCatalogAdvanceMs
      await t.run(async ctx => {
        await ctx.db.insert('learnAssessmentExposures', {
          userId: tokenIdentifier,
          storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
          createdAt: futureCatalogTime + 100,
          purpose: 'assistance_requested_denied',
          status: 'requested_denied',
          projectionDigest: `sha256:${'c'.repeat(64)}`,
          deliveryReceiptHash: `sha256:${'d'.repeat(64)}`,
          serverTime: futureCatalogTime + 100,
          policyVersion: 'learn-v2.assessment-disclosure.v1',
          provenanceVersion: 'test.v1',
        })
      })
      vi.setSystemTime(futureCatalogTime)
    } else if (scenario === 'assessment case with _creationTime before catalog') {
      const futureCatalogTime = NOW + preCatalogAdvanceMs
      await t.run(async ctx => {
        const tpl = await seedMeasurementStorage(ctx, 'https://other.example|template-pre-case')
        await ctx.db.insert('learnAssessmentCases', {
          userId: tokenIdentifier,
          storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
          createdAt: futureCatalogTime + 100,
          caseKey: 'pre-creation-case',
          scenarioFingerprint: `sha256:${'1'.repeat(64)}`,
          solutionFingerprint: `sha256:${'2'.repeat(64)}`,
          identityPolicyVersion: 'policy.v1',
          identityValidationId: tpl.rows.learnMeasurementValidations,
          usageClass: 'instructional',
        })
      })
      vi.setSystemTime(futureCatalogTime)
    } else if (scenario === 'sealed mastery attempt with _creationTime before catalog') {
      const futureCatalogTime = NOW + preCatalogAdvanceMs
      const { blueprintRevisionId, objectiveId } = await seedScopedStructure(t, tokenIdentifier, NOW)
      await t.run(async ctx => {
        const tpl = await seedMeasurementStorage(ctx, 'https://other.example|template-pre-attempt')
        await ctx.db.insert('masteryAttempts', {
          userId: tokenIdentifier,
          blueprintRevisionId,
          objectiveId,
          submissionId: tpl.rows.learnResponses,
          attemptedAt: futureCatalogTime + 100,
          acceptedAt: futureCatalogTime + 100,
          idempotencyKey: 'pre-creation-sealed-attempt',
          kind: 'independent_application',
          serverScorePercent: 90,
          masteryStateAfter: 'independent',
        })
      })
      vi.setSystemTime(futureCatalogTime)
    } else if (scenario === 'response with _creationTime before catalog') {
      const futureCatalogTime = NOW + preCatalogAdvanceMs
      await t.run(async ctx => {
        const tpl = await seedMeasurementStorage(ctx, 'https://other.example|template-pre-response')
        const templateResponse = (await ctx.db.get(tpl.rows.learnResponses))!
        const { _id: _omitId, _creationTime: _omitTime, ...rest } = templateResponse
        await ctx.db.insert('learnResponses', {
          ...rest,
          userId: tokenIdentifier,
          createdAt: futureCatalogTime + 100,
          acceptedAt: futureCatalogTime + 100,
        })
      })
      vi.setSystemTime(futureCatalogTime)
    }

    const catalogTime = Date.now()
    await t.mutation(provisioning.provisionAssessmentCatalog, {
      tokenIdentifier,
      authority: makeAuthority({ attestedAt: catalogTime }),
      instrumentationEpoch: EPOCH_V1,
      historyBasisVersion: BASIS_V1,
      historyCoverageWatermark: WATERMARK_V1,
      measurementCapability: { enabled: true },
    })

    const exposureBase = {
      userId: tokenIdentifier,
      storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
      createdAt: catalogTime,
      projectionDigest: `sha256:${'c'.repeat(64)}`,
      deliveryReceiptHash: `sha256:${'d'.repeat(64)}`,
      serverTime: catalogTime + 100,
      policyVersion: 'learn-v2.assessment-disclosure.v1',
      provenanceVersion: 'test.v1',
    }

    await t.run(async ctx => {
      if (scenario === 'active pilot retirement on user') {
        const user = (await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', tokenIdentifier)).unique())!
        await ctx.db.patch(user._id, { hasRetiringPilot: true })
      } else if (scenario === 'ambiguous exposure (unknown)') {
        await ctx.db.insert('learnAssessmentExposures', { ...exposureBase, purpose: 'teaching', status: 'unknown' })
      } else if (scenario === 'ambiguous exposure (possible)') {
        await ctx.db.insert('learnAssessmentExposures', { ...exposureBase, purpose: 'teaching', status: 'possible' })
      } else if (scenario === 'pre-catalog exposure') {
        const caseId = await ctx.db.insert('learnAssessmentCases', {
          userId: tokenIdentifier,
          storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
          createdAt: catalogTime,
          caseKey: 'case-pre-exp',
          scenarioFingerprint: `sha256:${'1'.repeat(64)}`,
          solutionFingerprint: `sha256:${'2'.repeat(64)}`,
          identityPolicyVersion: 'policy.v1',
          usageClass: 'unknown',
        })
        await ctx.db.insert('learnAssessmentExposures', { ...exposureBase, caseId, purpose: 'teaching', status: 'granted', serverTime: catalogTime - 1 })
      } else if (scenario === 'exposure with createdAt before catalog') {
        await ctx.db.insert('learnAssessmentExposures', {
          ...exposureBase,
          createdAt: catalogTime - 5,
          serverTime: catalogTime + 100,
          purpose: 'assistance_requested_denied',
          status: 'requested_denied',
        })
      } else if (scenario === 'unidentified imported exposure') {
        await ctx.db.insert('learnAssessmentExposures', { ...exposureBase, purpose: 'imported', status: 'known', observedAt: catalogTime + 10 })
      } else if (scenario === 'imported exposure missing observedAt') {
        const seeded = await seedMeasurementStorage(ctx, tokenIdentifier)
        await ctx.db.delete(seeded.rows.learnAssessmentCatalogs)
        await ctx.db.delete(seeded.rows.learnResponses)
        await ctx.db.delete(seeded.rows.learnAssessmentExposures)
        await ctx.db.delete(seeded.studySessionId)
        await ctx.db.patch(seeded.rows.learnAssessmentCases, { createdAt: catalogTime })
        await ctx.db.insert('learnAssessmentExposures', {
          ...exposureBase,
          caseId: seeded.rows.learnAssessmentCases,
          purpose: 'imported',
          status: 'known',
        })
      } else if (scenario === 'unidentified non-denied exposure') {
        await ctx.db.insert('learnAssessmentExposures', { ...exposureBase, purpose: 'teaching', status: 'granted' })
      } else if (scenario === 'mismatched denied-help status on teaching exposure') {
        await ctx.db.insert('learnAssessmentExposures', { ...exposureBase, purpose: 'teaching', status: 'requested_denied' })
      } else if (scenario === 'mismatched denied-help purpose with granted status') {
        await ctx.db.insert('learnAssessmentExposures', { ...exposureBase, purpose: 'assistance_requested_denied', status: 'granted' })
      } else if (scenario === 'retired pilot stimulus exposure tombstone') {
        await ctx.db.insert('learnPilotStimulusExposures', {
          userId: tokenIdentifier,
          stimulusHash: `sha256:${'8'.repeat(64)}`,
        })
      } else if (scenario === 'pilot stimulus exposure scan overflow (>64)') {
        for (let i = 0; i < LEARN_MEASUREMENT_ATTESTATION_SCAN_LIMIT + 1; i++) {
          await ctx.db.insert('learnPilotStimulusExposures', {
            userId: tokenIdentifier,
            stimulusHash: `sha256:${String(i).padStart(64, '0')}`,
          })
        }
      } else if (scenario === 'pre-catalog assessment case') {
        await ctx.db.insert('learnAssessmentCases', {
          userId: tokenIdentifier,
          storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
          createdAt: catalogTime - 5,
          caseKey: 'case-pre',
          scenarioFingerprint: `sha256:${'1'.repeat(64)}`,
          solutionFingerprint: `sha256:${'2'.repeat(64)}`,
          identityPolicyVersion: 'policy.v1',
          usageClass: 'unknown',
        })
      } else if (scenario === 'unclassified assessment case') {
        await ctx.db.insert('learnAssessmentCases', {
          userId: tokenIdentifier,
          storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
          createdAt: catalogTime,
          caseKey: 'case-unclassified',
          scenarioFingerprint: `sha256:${'1'.repeat(64)}`,
          solutionFingerprint: `sha256:${'2'.repeat(64)}`,
          identityPolicyVersion: 'policy.v1',
          usageClass: 'unknown',
        })
      } else if (
        scenario === 'post-catalog uninstrumented started session'
        || scenario === 'post-catalog uninstrumented ready session'
        || scenario === 'post-catalog uninstrumented cancelled session'
        || scenario === 'post-catalog uninstrumented blocked session'
        || scenario === 'post-catalog uninstrumented needs_reschedule session'
        || scenario === 'post-catalog planned session with hint used'
        || scenario === 'post-catalog planned session with answer revealed'
      ) {
        const folderId = await ctx.db.insert('folders', { userId: tokenIdentifier, name: 'F', documentCount: 0 })
        const learningVoidId = await ctx.db.insert('learningVoids', {
          userId: tokenIdentifier, folderId, title: 'V', status: 'active', revision: 1, createdAt: catalogTime, updatedAt: catalogTime,
        })
        const blueprintId = await ctx.db.insert('learnBlueprints', { userId: tokenIdentifier, learningVoidId, revision: 1, createdAt: catalogTime })
        const blueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', {
          userId: tokenIdentifier, blueprintId, learningVoidId, revision: 1, recordRevision: 1, status: 'accepted', createdAt: catalogTime, updatedAt: catalogTime,
        })
        const objectiveId = await ctx.db.insert('learnObjectives', { userId: tokenIdentifier, blueprintRevisionId, order: 0, title: 'O', depth: 'working' })
        const studyPlanId = await ctx.db.insert('studyPlans', { userId: tokenIdentifier, learningVoidId, revision: 1, createdAt: catalogTime })
        const studyPlanRevisionId = await ctx.db.insert('studyPlanRevisions', {
          userId: tokenIdentifier, studyPlanId, learningVoidId, revision: 1, recordRevision: 1, status: 'accepted', blueprintRevisionId, blueprintRecordRevision: 1, timezone: 'UTC', createdAt: catalogTime,
        })
        const status =
          scenario === 'post-catalog uninstrumented started session' ? 'completed'
          : scenario === 'post-catalog uninstrumented ready session' ? 'ready'
          : scenario === 'post-catalog uninstrumented cancelled session' ? 'cancelled'
          : scenario === 'post-catalog uninstrumented blocked session' ? 'blocked'
          : scenario === 'post-catalog uninstrumented needs_reschedule session' ? 'needs_reschedule'
          : 'planned'
        await ctx.db.insert('studySessions', {
          userId: tokenIdentifier,
          studyPlanRevisionId,
          primaryObjectiveId: objectiveId,
          status,
          revision: 2,
          scheduledStartAt: catalogTime,
          ...(scenario === 'post-catalog planned session with hint used' ? { substantiveHintUsedAt: catalogTime + 10 } : {}),
          ...(scenario === 'post-catalog planned session with answer revealed' ? { answerRevealedAt: catalogTime + 10 } : {}),
        })
      } else if (scenario === 'post-catalog started session with only denied-help exposure') {
        const folderId = await ctx.db.insert('folders', { userId: tokenIdentifier, name: 'F', documentCount: 0 })
        const learningVoidId = await ctx.db.insert('learningVoids', {
          userId: tokenIdentifier, folderId, title: 'V', status: 'active', revision: 1, createdAt: catalogTime, updatedAt: catalogTime,
        })
        const blueprintId = await ctx.db.insert('learnBlueprints', { userId: tokenIdentifier, learningVoidId, revision: 1, createdAt: catalogTime })
        const blueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', {
          userId: tokenIdentifier, blueprintId, learningVoidId, revision: 1, recordRevision: 1, status: 'accepted', createdAt: catalogTime, updatedAt: catalogTime,
        })
        const objectiveId = await ctx.db.insert('learnObjectives', { userId: tokenIdentifier, blueprintRevisionId, order: 0, title: 'O', depth: 'working' })
        const studyPlanId = await ctx.db.insert('studyPlans', { userId: tokenIdentifier, learningVoidId, revision: 1, createdAt: catalogTime })
        const studyPlanRevisionId = await ctx.db.insert('studyPlanRevisions', {
          userId: tokenIdentifier, studyPlanId, learningVoidId, revision: 1, recordRevision: 1, status: 'accepted', blueprintRevisionId, blueprintRecordRevision: 1, timezone: 'UTC', createdAt: catalogTime,
        })
        const studySessionId = await ctx.db.insert('studySessions', {
          userId: tokenIdentifier, studyPlanRevisionId, primaryObjectiveId: objectiveId, status: 'in_progress', revision: 2, scheduledStartAt: catalogTime,
        })
        await ctx.db.insert('learnAssessmentExposures', {
          ...exposureBase,
          studySessionId,
          purpose: 'assistance_requested_denied',
          status: 'requested_denied',
        })
      } else if (
        scenario === 'pre-catalog thread activity'
        || scenario === 'post-catalog uninstrumented started thread activity'
        || scenario === 'post-catalog uninstrumented eligible thread activity'
        || scenario === 'post-catalog uninstrumented blocked thread activity'
        || scenario === 'post-catalog uninstrumented replaced thread activity'
        || scenario === 'thread activity scan overflow (>64)'
      ) {
        const tpl = await seedMeasurementStorage(ctx, 'https://other.example|template-thread-activity')
        const template = (await ctx.db.query('learningThreadActivities').withIndex('by_userId', q => q.eq('userId', 'https://other.example|template-thread-activity')).first())!
        const { _id: _omitId, _creationTime: _omitTime, ...rest } = template
        if (scenario === 'pre-catalog thread activity') {
          await ctx.db.insert('learningThreadActivities', {
            ...rest,
            userId: tokenIdentifier,
            status: 'eligible',
            createdAt: catalogTime - 50,
            updatedAt: catalogTime - 50,
          })
        } else if (scenario !== 'thread activity scan overflow (>64)') {
          const status =
            scenario === 'post-catalog uninstrumented started thread activity' ? 'started'
            : scenario === 'post-catalog uninstrumented eligible thread activity' ? 'eligible'
            : scenario === 'post-catalog uninstrumented blocked thread activity' ? 'blocked'
            : 'replaced'
          await ctx.db.insert('learningThreadActivities', {
            ...rest,
            userId: tokenIdentifier,
            status,
            createdAt: catalogTime,
            updatedAt: catalogTime,
          })
        } else {
          for (let i = 0; i < LEARN_MEASUREMENT_ATTESTATION_SCAN_LIMIT + 1; i++) {
            await ctx.db.insert('learningThreadActivities', {
              ...rest,
              userId: tokenIdentifier,
              activityId: `overflow-activity-${i}`,
              boundaryOrdinal: i + 1,
              status: 'eligible',
              createdAt: catalogTime,
              updatedAt: catalogTime,
            })
          }
        }
        expect(tpl.folderId).toBeDefined()
      } else if (scenario === 'pre-catalog response slot' || scenario === 'response slot scan overflow (>64)') {
        const tpl = await seedMeasurementStorage(ctx, 'https://other.example|template-slot')
        const template = (await ctx.db.get(tpl.rows.learnResponseSlots))!
        const { _id: _omitId, _creationTime: _omitTime, ...rest } = template
        if (scenario === 'pre-catalog response slot') {
          await ctx.db.insert('learnResponseSlots', {
            ...rest,
            userId: tokenIdentifier,
            slotKey: 'pre-catalog-slot',
            createdAt: catalogTime - 50,
          })
        } else {
          for (let i = 0; i < LEARN_MEASUREMENT_ATTESTATION_SCAN_LIMIT + 1; i++) {
            await ctx.db.insert('learnResponseSlots', {
              ...rest,
              userId: tokenIdentifier,
              slotKey: `overflow-slot-${i}`,
              createdAt: catalogTime,
            })
          }
        }
      } else if (scenario === 'pre-catalog assessment opportunity' || scenario === 'opportunity scan overflow (>64)') {
        const tpl = await seedMeasurementStorage(ctx, 'https://other.example|template-opp')
        const template = (await ctx.db.get(tpl.rows.learnAssessmentOpportunities))!
        const { _id: _omitId, _creationTime: _omitTime, ...rest } = template
        if (scenario === 'pre-catalog assessment opportunity') {
          await ctx.db.insert('learnAssessmentOpportunities', {
            ...rest,
            userId: tokenIdentifier,
            delayedCheckId: 'pre-catalog-opp',
            createdAt: catalogTime - 50,
          })
        } else {
          for (let i = 0; i < LEARN_MEASUREMENT_ATTESTATION_SCAN_LIMIT + 1; i++) {
            await ctx.db.insert('learnAssessmentOpportunities', {
              ...rest,
              userId: tokenIdentifier,
              delayedCheckId: `overflow-opp-${i}`,
              createdAt: catalogTime,
            })
          }
        }
      } else if (scenario === 'legacy unsealed mastery attempt') {
        const folderId = await ctx.db.insert('folders', { userId: tokenIdentifier, name: 'F', documentCount: 0 })
        const learningVoidId = await ctx.db.insert('learningVoids', {
          userId: tokenIdentifier, folderId, title: 'V', status: 'active', revision: 1, createdAt: catalogTime, updatedAt: catalogTime,
        })
        const blueprintId = await ctx.db.insert('learnBlueprints', { userId: tokenIdentifier, learningVoidId, revision: 1, createdAt: catalogTime })
        const blueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', {
          userId: tokenIdentifier, blueprintId, learningVoidId, revision: 1, recordRevision: 1, status: 'accepted', createdAt: catalogTime, updatedAt: catalogTime,
        })
        const objectiveId = await ctx.db.insert('learnObjectives', { userId: tokenIdentifier, blueprintRevisionId, order: 0, title: 'O', depth: 'working' })
        await ctx.db.insert('masteryAttempts', {
          userId: tokenIdentifier,
          blueprintRevisionId,
          objectiveId,
          attemptedAt: catalogTime + 100,
          idempotencyKey: 'legacy-attempt-unsealed',
          kind: 'independent_application',
          serverScorePercent: 90,
          result: 'independent',
          usedHint: false,
          usedReveal: false,
        })
      } else if (scenario === 'pre-catalog response') {
        const seeded = await seedMeasurementStorage(ctx, tokenIdentifier)
        await ctx.db.delete(seeded.rows.learnAssessmentCatalogs)
        await ctx.db.patch(seeded.rows.learnResponses, { acceptedAt: catalogTime - 50 })
      } else if (scenario === 'response with createdAt before catalog') {
        const tpl = await seedMeasurementStorage(ctx, 'https://other.example|template-response-createdat')
        const templateResponse = (await ctx.db.get(tpl.rows.learnResponses))!
        const { _id: _omitId, _creationTime: _omitTime, ...rest } = templateResponse
        await ctx.db.insert('learnResponses', {
          ...rest,
          userId: tokenIdentifier,
          createdAt: catalogTime - 50,
          acceptedAt: catalogTime + 100,
        })
      } else if (scenario === 'exposure scan overflow (>64)') {
        for (let i = 0; i < LEARN_MEASUREMENT_ATTESTATION_SCAN_LIMIT + 1; i++) {
          await ctx.db.insert('learnAssessmentExposures', {
            ...exposureBase,
            purpose: 'assistance_requested_denied',
            status: 'requested_denied',
            deliveryReceiptHash: `sha256:${String(i).padStart(64, '0')}`,
          })
        }
      }
    })

    vi.setSystemTime(catalogTime + 200)
    const state = await t.query(provisioning.readMeasurementAttestationState, { tokenIdentifier })
    expect(state.catalog.prospectiveAudit?.eligibleForProspectiveComplete).toBe(false)
    expect(state.catalog.prospectiveAudit?.blockingReasons).toContain(expectedError)

    await expect(t.mutation(provisioning.attestCatalogHistoryCompleteness, {
      tokenIdentifier,
      authority: makeAuthority({ attestedAt: catalogTime + 200 }),
      historyCompleteness: 'prospective_complete',
      expectedCatalogRevision: 1,
      evidence: {
        scope: 'owner_prospective_history',
        instrumentationEpoch: EPOCH_V1,
        historyBasisVersion: BASIS_V1,
        historyCoverageWatermark: WATERMARK_V1,
        prospectiveCutoffAt: catalogTime + 200,
        evidenceDigest: state.catalog.prospectiveAudit!.evidenceDigest,
        auditBasis: {
          mode: 'prospective_only',
          backfillClaimed: false,
          emptyCatalogAssumedClean: false,
        },
      },
    })).rejects.toThrow(state.catalog.prospectiveAudit!.blockingReasons[0]!)
  })

  test('allows prospective_complete with post-catalog denied-help facts and post-catalog strictly ungenerated planned/generation_failed sessions', async () => {
    const { t, tokenIdentifier } = await setupLearner()
    await t.mutation(provisioning.provisionAssessmentCatalog, {
      tokenIdentifier,
      authority: makeAuthority(),
      instrumentationEpoch: EPOCH_V1,
      historyBasisVersion: BASIS_V1,
      historyCoverageWatermark: WATERMARK_V1,
      measurementCapability: { enabled: true },
    })

    vi.setSystemTime(NOW + 500)
    const { studyPlanRevisionId, objectiveId } = await seedScopedStructure(t, tokenIdentifier, NOW + 500)
    await t.run(async ctx => {
      await ctx.db.insert('studySessions', {
        userId: tokenIdentifier,
        studyPlanRevisionId,
        primaryObjectiveId: objectiveId,
        status: 'planned',
        revision: 1,
        scheduledStartAt: NOW + 1_000,
      })
      await ctx.db.insert('studySessions', {
        userId: tokenIdentifier,
        studyPlanRevisionId,
        primaryObjectiveId: objectiveId,
        status: 'generation_failed',
        revision: 1,
        scheduledStartAt: NOW + 2_000,
      })
      await ctx.db.insert('learnAssessmentExposures', {
        userId: tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: NOW + 500,
        purpose: 'assistance_requested_denied',
        status: 'requested_denied',
        projectionDigest: `sha256:${'a'.repeat(64)}`,
        deliveryReceiptHash: `sha256:${'b'.repeat(64)}`,
        serverTime: NOW + 500,
        policyVersion: 'learn-v2.assessment-disclosure.v1',
        provenanceVersion: 'test.v1',
      })
    })

    const state = await t.query(provisioning.readMeasurementAttestationState, { tokenIdentifier })
    expect(state.catalog.prospectiveAudit?.eligibleForProspectiveComplete).toBe(true)

    const attested = await t.mutation(provisioning.attestCatalogHistoryCompleteness, {
      tokenIdentifier,
      authority: makeAuthority({ attestedAt: NOW + 500 }),
      historyCompleteness: 'prospective_complete',
      expectedCatalogRevision: 1,
      evidence: {
        scope: 'owner_prospective_history',
        instrumentationEpoch: EPOCH_V1,
        historyBasisVersion: BASIS_V1,
        historyCoverageWatermark: WATERMARK_V1,
        prospectiveCutoffAt: NOW + 500,
        evidenceDigest: state.catalog.prospectiveAudit!.evidenceDigest,
        auditBasis: {
          mode: 'prospective_only',
          backfillClaimed: false,
          emptyCatalogAssumedClean: false,
        },
      },
    })
    expect(attested.status).toBe('updated')
    expect(attested.historyCompleteness).toBe('prospective_complete')
    expect(attested.catalogRevision).toBe(2)
  })

  test('enforces prospectiveCutoffAt >= latestObservedAt and accepts post-catalog matched pilot stimulus exposures and instrumented thread activities', async () => {
    const { t, tokenIdentifier } = await setupLearner()
    await t.mutation(provisioning.provisionAssessmentCatalog, {
      tokenIdentifier,
      authority: makeAuthority(),
      instrumentationEpoch: EPOCH_V1,
      historyBasisVersion: BASIS_V1,
      historyCoverageWatermark: WATERMARK_V1,
      measurementCapability: { enabled: true },
    })

    vi.setSystemTime(NOW + 500)
    const stimulusHash = `sha256:${'7'.repeat(64)}`
    await t.run(async ctx => {
      const tpl = await seedMeasurementStorage(ctx, 'https://other.example|template-clean-post-catalog')
      const templateActivity = (await ctx.db.query('learningThreadActivities')
        .withIndex('by_userId', q => q.eq('userId', 'https://other.example|template-clean-post-catalog'))
        .first())!
      const { _id: _omitActId, _creationTime: _omitActTime, ...actRest } = templateActivity

      const caseId = await ctx.db.insert('learnAssessmentCases', {
        userId: tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: NOW + 500,
        caseKey: 'post-catalog-case',
        scenarioFingerprint: `sha256:${'1'.repeat(64)}`,
        solutionFingerprint: `sha256:${'2'.repeat(64)}`,
        identityPolicyVersion: 'policy.v1',
        identityValidationId: tpl.rows.learnMeasurementValidations,
        usageClass: 'instructional',
      })
      const startedActivityId = await ctx.db.insert('learningThreadActivities', {
        ...actRest,
        userId: tokenIdentifier,
        activityId: 'post-catalog-started',
        boundaryOrdinal: 1,
        status: 'started',
        createdAt: NOW + 500,
        updatedAt: NOW + 500,
      })
      const eligibleActivityId = await ctx.db.insert('learningThreadActivities', {
        ...actRest,
        userId: tokenIdentifier,
        activityId: 'post-catalog-eligible',
        boundaryOrdinal: 2,
        status: 'eligible',
        createdAt: NOW + 500,
        updatedAt: NOW + 500,
      })
      await ctx.db.insert('learnAssessmentExposures', {
        userId: tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: NOW + 500,
        caseId,
        activityId: startedActivityId,
        stimulusHash,
        purpose: 'teaching',
        status: 'granted',
        projectionDigest: `sha256:${'a'.repeat(64)}`,
        deliveryReceiptHash: `sha256:${'b'.repeat(64)}`,
        serverTime: NOW + 500,
        policyVersion: 'learn-v2.assessment-disclosure.v1',
        provenanceVersion: 'test.v1',
      })
      await ctx.db.insert('learnAssessmentExposures', {
        userId: tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: NOW + 500,
        caseId,
        activityId: eligibleActivityId,
        purpose: 'teaching',
        status: 'granted',
        projectionDigest: `sha256:${'c'.repeat(64)}`,
        deliveryReceiptHash: `sha256:${'d'.repeat(64)}`,
        serverTime: NOW + 500,
        policyVersion: 'learn-v2.assessment-disclosure.v1',
        provenanceVersion: 'test.v1',
      })
      await ctx.db.insert('learnPilotStimulusExposures', {
        userId: tokenIdentifier,
        stimulusHash,
      })
      expect(tpl.folderId).toBeDefined()
    })

    const state = await t.query(provisioning.readMeasurementAttestationState, { tokenIdentifier })
    expect(state.catalog.prospectiveAudit?.eligibleForProspectiveComplete).toBe(true)
    expect(state.catalog.prospectiveAudit?.latestObservedAt).toBe(NOW + 500)
    expect(state.catalog.prospectiveAudit?.observedCounts).toEqual({
      exposures: 2,
      pilotStimulusExposures: 1,
      cases: 1,
      sessions: 0,
      threadActivities: 2,
      attempts: 0,
      responseSlots: 0,
      responses: 0,
      opportunities: 0,
    })

    // prospectiveCutoffAt earlier than post-catalog observed records is rejected even though >= catalog.createdAt and <= attestedAt.
    await expect(t.mutation(provisioning.attestCatalogHistoryCompleteness, {
      tokenIdentifier,
      authority: makeAuthority({ attestedAt: NOW + 500 }),
      historyCompleteness: 'prospective_complete',
      expectedCatalogRevision: 1,
      evidence: {
        scope: 'owner_prospective_history',
        instrumentationEpoch: EPOCH_V1,
        historyBasisVersion: BASIS_V1,
        historyCoverageWatermark: WATERMARK_V1,
        prospectiveCutoffAt: NOW + 250,
        evidenceDigest: state.catalog.prospectiveAudit!.evidenceDigest,
        auditBasis: {
          mode: 'prospective_only',
          backfillClaimed: false,
          emptyCatalogAssumedClean: false,
        },
      },
    })).rejects.toThrow('invalid_prospective_cutoff')

    // prospectiveCutoffAt pinned at or after latestObservedAt succeeds.
    const attested = await t.mutation(provisioning.attestCatalogHistoryCompleteness, {
      tokenIdentifier,
      authority: makeAuthority({ attestedAt: NOW + 500 }),
      historyCompleteness: 'prospective_complete',
      expectedCatalogRevision: 1,
      evidence: {
        scope: 'owner_prospective_history',
        instrumentationEpoch: EPOCH_V1,
        historyBasisVersion: BASIS_V1,
        historyCoverageWatermark: WATERMARK_V1,
        prospectiveCutoffAt: NOW + 500,
        evidenceDigest: state.catalog.prospectiveAudit!.evidenceDigest,
        auditBasis: {
          mode: 'prospective_only',
          backfillClaimed: false,
          emptyCatalogAssumedClean: false,
        },
      },
    })
    expect(attested).toMatchObject({ status: 'updated', historyCompleteness: 'prospective_complete', catalogRevision: 2 })
  })
})

describe('Rejection of unsupported watermark history coverage claims (#604)', () => {
  test('rejects missing watermark, wrong sourceVersion, stale sequence, missing/mismatched/stale dueWorkThrough, revoked watermark, gaps, unresolved due work, and legacy claims', async () => {
    const { t, tokenIdentifier } = await setupLearner()

    // Missing watermark fails closed.
    await expect(t.mutation(provisioning.attestWatermarkHistoryCoverage, {
      tokenIdentifier,
      authority: makeAuthority(),
      historyCoverage: 'complete',
      expectedSequence: 0,
      expectedSourceVersion: LEARN_V2_MEASUREMENT_REPORT_SOURCE_VERSION,
      evidence: {
        scope: 'owner_report_watermark_coverage',
        expectedDueWorkThrough: NOW,
        evidenceDigest: `sha256:${'a'.repeat(64)}`,
        auditBasis: { mode: 'prospective_source_verified', backfillClaimed: false },
      },
    })).rejects.toThrow('watermark_not_found')

    // Fact writer creates watermark with dueWorkThrough: null and historyCoverage: 'unknown'.
    const seeded = await seedCleanWatermarkWithFacts(t, tokenIdentifier, { dueWorkThrough: null, factCount: 3 })

    // Wrong sourceVersion rejected.
    await expect(t.mutation(provisioning.attestWatermarkHistoryCoverage, {
      tokenIdentifier,
      authority: makeAuthority(),
      historyCoverage: 'complete',
      expectedSequence: 3,
      expectedSourceVersion: 'learn-v2.measurement-report-source.v3',
    })).rejects.toThrow('watermark_source_version_mismatch')

    // Stale expectedSequence rejected.
    await expect(t.mutation(provisioning.attestWatermarkHistoryCoverage, {
      tokenIdentifier,
      authority: makeAuthority(),
      historyCoverage: 'complete',
      expectedSequence: 2,
      expectedSourceVersion: LEARN_V2_MEASUREMENT_REPORT_SOURCE_VERSION,
    })).rejects.toThrow('watermark_sequence_conflict')

    // Missing dueWorkThrough (null) rejected.
    const stateNullDueWork = await t.query(provisioning.readMeasurementAttestationState, { tokenIdentifier })
    expect(stateNullDueWork.watermark.coverageAudit?.blockingReasons).toContain('due_work_coverage_missing')
    await expect(t.mutation(provisioning.attestWatermarkHistoryCoverage, {
      tokenIdentifier,
      authority: makeAuthority(),
      historyCoverage: 'complete',
      expectedSequence: 3,
      expectedSourceVersion: LEARN_V2_MEASUREMENT_REPORT_SOURCE_VERSION,
      evidence: {
        scope: 'owner_report_watermark_coverage',
        expectedDueWorkThrough: NOW,
        evidenceDigest: stateNullDueWork.watermark.coverageAudit!.evidenceDigest,
        auditBasis: { mode: 'prospective_source_verified', backfillClaimed: false },
      },
    })).rejects.toThrow('due_work_coverage_missing')

    // Stale dueWorkThrough (older than latest fact) rejected.
    await t.run(ctx => ctx.db.patch(seeded.watermarkId, { dueWorkThrough: NOW - 5_000 }))
    const stateStaleDue = await t.query(provisioning.readMeasurementAttestationState, { tokenIdentifier })
    expect(stateStaleDue.watermark.coverageAudit?.blockingReasons).toContain('due_work_coverage_stale')
    await expect(t.mutation(provisioning.attestWatermarkHistoryCoverage, {
      tokenIdentifier,
      authority: makeAuthority(),
      historyCoverage: 'complete',
      expectedSequence: 3,
      expectedSourceVersion: LEARN_V2_MEASUREMENT_REPORT_SOURCE_VERSION,
      evidence: {
        scope: 'owner_report_watermark_coverage',
        expectedDueWorkThrough: NOW - 5_000,
        evidenceDigest: stateStaleDue.watermark.coverageAudit!.evidenceDigest,
        auditBasis: { mode: 'prospective_source_verified', backfillClaimed: false },
      },
    })).rejects.toThrow('due_work_coverage_stale')

    // Set valid dueWorkThrough, then test revoked watermark.
    await t.run(ctx => ctx.db.patch(seeded.watermarkId, { dueWorkThrough: NOW, reportRevokedAt: NOW - 10 }))
    const stateRevoked = await t.query(provisioning.readMeasurementAttestationState, { tokenIdentifier })
    expect(stateRevoked.watermark.revoked).toBe(true)
    expect(stateRevoked.watermark.coverageAudit?.blockingReasons).toContain('watermark_revoked')
    await expect(t.mutation(provisioning.attestWatermarkHistoryCoverage, {
      tokenIdentifier,
      authority: makeAuthority(),
      historyCoverage: 'complete',
      expectedSequence: 3,
      expectedSourceVersion: LEARN_V2_MEASUREMENT_REPORT_SOURCE_VERSION,
      evidence: {
        scope: 'owner_report_watermark_coverage',
        expectedDueWorkThrough: NOW,
        evidenceDigest: stateRevoked.watermark.coverageAudit!.evidenceDigest,
        auditBasis: { mode: 'prospective_source_verified', backfillClaimed: false },
      },
    })).rejects.toThrow('watermark_revoked')

    // Clear revocation, test unresolved due work.
    const dueWorkId = await t.run(async ctx => {
      await ctx.db.patch(seeded.watermarkId, { reportRevokedAt: undefined })
      return await ctx.db.insert('learnMeasurementDueWork', {
        userId: tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: NOW,
        updatedAt: NOW,
        key: 'owner',
        kind: 'owner',
        state: 'pending',
        dueAt: NOW - 1,
        nextAttemptAt: NOW - 1,
        attempts: 0,
        generation: 0,
      })
    })
    const statePendingWork = await t.query(provisioning.readMeasurementAttestationState, { tokenIdentifier })
    expect(statePendingWork.watermark.coverageAudit?.blockingReasons).toContain('unresolved_due_work_present')
    await expect(t.mutation(provisioning.attestWatermarkHistoryCoverage, {
      tokenIdentifier,
      authority: makeAuthority(),
      historyCoverage: 'complete',
      expectedSequence: 3,
      expectedSourceVersion: LEARN_V2_MEASUREMENT_REPORT_SOURCE_VERSION,
      evidence: {
        scope: 'owner_report_watermark_coverage',
        expectedDueWorkThrough: NOW,
        evidenceDigest: statePendingWork.watermark.coverageAudit!.evidenceDigest,
        auditBasis: { mode: 'prospective_source_verified', backfillClaimed: false },
      },
    })).rejects.toThrow('unresolved_due_work_present')

    // Change due work to parked -> due_work_fault_present.
    await t.run(ctx => ctx.db.patch(dueWorkId, { state: 'parked' }))
    const stateFault = await t.query(provisioning.readMeasurementAttestationState, { tokenIdentifier })
    expect(stateFault.watermark.coverageAudit?.blockingReasons).toContain('due_work_fault_present')

    // Remove due work, introduce a fact sequence gap (delete fact #2).
    const fact2 = await t.run(async ctx => {
      await ctx.db.delete(dueWorkId)
      const row = (await ctx.db
        .query('learnMeasurementReportFacts')
        .withIndex('by_userId_and_sequence', q => q.eq('userId', tokenIdentifier).eq('sequence', 2))
        .unique())!
      await ctx.db.delete(row._id)
      return row
    })
    const stateGap = await t.query(provisioning.readMeasurementAttestationState, { tokenIdentifier })
    expect(stateGap.watermark.coverageAudit?.blockingReasons).toContain('watermark_fact_sequence_gap')
    await expect(t.mutation(provisioning.attestWatermarkHistoryCoverage, {
      tokenIdentifier,
      authority: makeAuthority(),
      historyCoverage: 'complete',
      expectedSequence: 3,
      expectedSourceVersion: LEARN_V2_MEASUREMENT_REPORT_SOURCE_VERSION,
      evidence: {
        scope: 'owner_report_watermark_coverage',
        expectedDueWorkThrough: NOW,
        evidenceDigest: stateGap.watermark.coverageAudit!.evidenceDigest,
        auditBasis: { mode: 'prospective_source_verified', backfillClaimed: false },
      },
    })).rejects.toThrow('watermark_fact_sequence_gap')

    // Replace gap with a valid contiguous scope_retired tombstone -> now eligible!
    await t.run(async ctx => {
      await ctx.db.insert('learnMeasurementReportFacts', {
        userId: tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: fact2.createdAt,
        sequence: 2,
        retiredThrough: 2,
        epoch: EPOCH_V1,
        factVersion: LEARN_V2_MEASUREMENT_REPORT_SOURCE_VERSION,
        occurredAt: fact2.occurredAt,
        fact: { kind: 'scope_retired' },
      })
    })
    const stateRecovered = await t.query(provisioning.readMeasurementAttestationState, { tokenIdentifier })
    expect(stateRecovered.watermark.coverageAudit?.eligibleForComplete).toBe(true)
    expect(stateRecovered.watermark.coverageAudit?.retiredRangeCount).toBe(1)

    const attested = await t.mutation(provisioning.attestWatermarkHistoryCoverage, {
      tokenIdentifier,
      authority: makeAuthority(),
      historyCoverage: 'complete',
      expectedSequence: 3,
      expectedSourceVersion: LEARN_V2_MEASUREMENT_REPORT_SOURCE_VERSION,
      evidence: {
        scope: 'owner_report_watermark_coverage',
        expectedDueWorkThrough: NOW,
        evidenceDigest: stateRecovered.watermark.coverageAudit!.evidenceDigest,
        auditBasis: { mode: 'prospective_source_verified', backfillClaimed: false },
      },
    })
    expect(attested).toMatchObject({ status: 'updated', historyCoverage: 'complete', sequence: 3 })
  })

  test('rejects retiring pilot, behind-facts sequence, invalid retired range, legacy claims/attempts, unapplied due opportunities, future/mismatched dueWorkThrough, digest drift, missing evidence/reason, and ambiguous watermarks', async () => {
    const { t, tokenIdentifier } = await setupLearner()
    const seeded = await seedCleanWatermarkWithFacts(t, tokenIdentifier, { dueWorkThrough: NOW, factCount: 2 })

    // Missing evidence when elevating to complete.
    await expect(t.mutation(provisioning.attestWatermarkHistoryCoverage, {
      tokenIdentifier,
      authority: makeAuthority(),
      historyCoverage: 'complete',
      expectedSequence: 2,
      expectedSourceVersion: LEARN_V2_MEASUREMENT_REPORT_SOURCE_VERSION,
    })).rejects.toThrow('evidence_basis_required')

    // Missing reasonCode when downgrading to unknown.
    await expect(t.mutation(provisioning.attestWatermarkHistoryCoverage, {
      tokenIdentifier,
      authority: makeAuthority(),
      historyCoverage: 'unknown',
      expectedSequence: 2,
      expectedSourceVersion: LEARN_V2_MEASUREMENT_REPORT_SOURCE_VERSION,
    })).rejects.toThrow('reason_code_required')

    const cleanState = await t.query(provisioning.readMeasurementAttestationState, { tokenIdentifier })
    expect(cleanState.watermark.coverageAudit?.eligibleForComplete).toBe(true)

    // Future expectedDueWorkThrough rejected.
    await expect(t.mutation(provisioning.attestWatermarkHistoryCoverage, {
      tokenIdentifier,
      authority: makeAuthority(),
      historyCoverage: 'complete',
      expectedSequence: 2,
      expectedSourceVersion: LEARN_V2_MEASUREMENT_REPORT_SOURCE_VERSION,
      evidence: {
        scope: 'owner_report_watermark_coverage',
        expectedDueWorkThrough: NOW + 1,
        evidenceDigest: cleanState.watermark.coverageAudit!.evidenceDigest,
        auditBasis: { mode: 'prospective_source_verified', backfillClaimed: false },
      },
    })).rejects.toThrow('due_work_coverage_in_future')

    // Mismatched expectedDueWorkThrough rejected.
    await expect(t.mutation(provisioning.attestWatermarkHistoryCoverage, {
      tokenIdentifier,
      authority: makeAuthority(),
      historyCoverage: 'complete',
      expectedSequence: 2,
      expectedSourceVersion: LEARN_V2_MEASUREMENT_REPORT_SOURCE_VERSION,
      evidence: {
        scope: 'owner_report_watermark_coverage',
        expectedDueWorkThrough: NOW - 1,
        evidenceDigest: cleanState.watermark.coverageAudit!.evidenceDigest,
        auditBasis: { mode: 'prospective_source_verified', backfillClaimed: false },
      },
    })).rejects.toThrow('due_work_coverage_mismatch')

    // Drifted evidence digest rejected.
    await expect(t.mutation(provisioning.attestWatermarkHistoryCoverage, {
      tokenIdentifier,
      authority: makeAuthority(),
      historyCoverage: 'complete',
      expectedSequence: 2,
      expectedSourceVersion: LEARN_V2_MEASUREMENT_REPORT_SOURCE_VERSION,
      evidence: {
        scope: 'owner_report_watermark_coverage',
        expectedDueWorkThrough: NOW,
        evidenceDigest: `sha256:${'f'.repeat(64)}`,
        auditBasis: { mode: 'prospective_source_verified', backfillClaimed: false },
      },
    })).rejects.toThrow('evidence_digest_mismatch')

    // Retiring pilot on watermark rejected.
    await t.run(ctx => ctx.db.patch(seeded.watermarkId, { hasRetiringPilot: true }))
    const retiringState = await t.query(provisioning.readMeasurementAttestationState, { tokenIdentifier })
    expect(retiringState.watermark.hasRetiringPilot).toBe(true)
    expect(retiringState.watermark.coverageAudit?.blockingReasons).toContain('watermark_pilot_retiring')
    await expect(t.mutation(provisioning.attestWatermarkHistoryCoverage, {
      tokenIdentifier,
      authority: makeAuthority(),
      historyCoverage: 'complete',
      expectedSequence: 2,
      expectedSourceVersion: LEARN_V2_MEASUREMENT_REPORT_SOURCE_VERSION,
      evidence: {
        scope: 'owner_report_watermark_coverage',
        expectedDueWorkThrough: NOW,
        evidenceDigest: retiringState.watermark.coverageAudit!.evidenceDigest,
        auditBasis: { mode: 'prospective_source_verified', backfillClaimed: false },
      },
    })).rejects.toThrow('watermark_pilot_retiring')
    await t.run(ctx => ctx.db.patch(seeded.watermarkId, { hasRetiringPilot: undefined }))

    // Unapplied due opportunity (openAt <= dueWorkThrough in preparing phase) rejected.
    const oppId = await t.run(async ctx => {
      const storage = await seedMeasurementStorage(ctx, 'https://other.example|template-only')
      const template = (await ctx.db.get(storage.rows.learnAssessmentOpportunities))!
      const { _id: _omitId, _creationTime: _omitTime, ...fields } = template
      return await ctx.db.insert('learnAssessmentOpportunities', {
        ...fields,
        userId: tokenIdentifier,
        delayedCheckId: 'unapplied-due-opp',
        phase: 'preparing',
        openAt: NOW - 10,
        closeAt: NOW + 10_000,
      })
    })
    const unappliedState = await t.query(provisioning.readMeasurementAttestationState, { tokenIdentifier })
    expect(unappliedState.watermark.coverageAudit?.blockingReasons).toContain('unapplied_due_opportunity_present')
    await expect(t.mutation(provisioning.attestWatermarkHistoryCoverage, {
      tokenIdentifier,
      authority: makeAuthority(),
      historyCoverage: 'complete',
      expectedSequence: 2,
      expectedSourceVersion: LEARN_V2_MEASUREMENT_REPORT_SOURCE_VERSION,
      evidence: {
        scope: 'owner_report_watermark_coverage',
        expectedDueWorkThrough: NOW,
        evidenceDigest: unappliedState.watermark.coverageAudit!.evidenceDigest,
        auditBasis: { mode: 'prospective_source_verified', backfillClaimed: false },
      },
    })).rejects.toThrow('unapplied_due_opportunity_present')
    await t.run(ctx => ctx.db.delete(oppId))

    // Legacy independent attempt without submissionId rejected.
    const { objectiveId } = await seedScopedStructure(t, tokenIdentifier, NOW)
    const legacyAttemptId = await t.run(ctx => ctx.db.insert('masteryAttempts', {
      userId: tokenIdentifier,
      objectiveId,
      kind: 'independent_application',
      idempotencyKey: 'legacy-independent-attempt-1',
      masteryStateAfter: 'independent',
      attemptedAt: NOW - 50,
    }))
    const legacyAttemptState = await t.query(provisioning.readMeasurementAttestationState, { tokenIdentifier })
    expect(legacyAttemptState.watermark.coverageAudit?.blockingReasons).toContain('legacy_independent_attempt_present')
    await expect(t.mutation(provisioning.attestWatermarkHistoryCoverage, {
      tokenIdentifier,
      authority: makeAuthority(),
      historyCoverage: 'complete',
      expectedSequence: 2,
      expectedSourceVersion: LEARN_V2_MEASUREMENT_REPORT_SOURCE_VERSION,
      evidence: {
        scope: 'owner_report_watermark_coverage',
        expectedDueWorkThrough: NOW,
        evidenceDigest: legacyAttemptState.watermark.coverageAudit!.evidenceDigest,
        auditBasis: { mode: 'prospective_source_verified', backfillClaimed: false },
      },
    })).rejects.toThrow('legacy_independent_attempt_present')
    await t.run(ctx => ctx.db.delete(legacyAttemptId))

    // Fact beyond watermark sequence + legacy independent_claim fact rejected.
    const extraFactId = await t.run(ctx => ctx.db.insert('learnMeasurementReportFacts', {
      userId: tokenIdentifier,
      storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
      createdAt: NOW,
      sequence: 3,
      epoch: EPOCH_V1,
      factVersion: LEARN_V2_MEASUREMENT_REPORT_SOURCE_VERSION,
      occurredAt: NOW,
      fact: {
        kind: 'independent_claim',
        claimKey: 'legacy:claim',
        claimSequence: 1,
        basisAttemptId: legacyAttemptId,
        masteryRecordRevision: 1,
        firstIndependentAt: NOW,
        firstIndependentLocalDate: '2026-10-01',
        firstIndependentTimezone: 'UTC',
        transitionVersion: 'learn-v2.mastery-transition.v1',
        claimFactSequence: 3,
        firstCheckOpportunityId: oppId,
        checkSequence: 1,
        stratum: {
          epoch: EPOCH_V1,
          baselineSha: 'b'.repeat(40),
          cohortVersion: 'cohort.v1',
          flow: 'v2_today',
          entryPoint: 'today',
          depth: 'working',
          familyId: null,
          familyRevision: null,
          familyValidationStatus: 'unknown',
          equivalenceVersion: null,
          responseKind: 'keyed',
          scorerConfiguration: {
            scoringKind: 'deterministic',
            configurationDigest: `sha256:${'c'.repeat(64)}`,
            scorerVersion: 'scorer.v1',
          },
        },
      },
    }))
    const behindState = await t.query(provisioning.readMeasurementAttestationState, { tokenIdentifier })
    expect(behindState.watermark.coverageAudit?.blockingReasons).toContain('watermark_sequence_behind_facts')
    expect(behindState.watermark.coverageAudit?.blockingReasons).toContain('legacy_independent_claim_present')
    await t.run(ctx => ctx.db.delete(extraFactId))

    // Invalid scope_retired fact (retiredThrough beyond watermark.sequence) rejected.
    const fact2 = await t.run(async ctx => {
      const row = (await ctx.db
        .query('learnMeasurementReportFacts')
        .withIndex('by_userId_and_sequence', q => q.eq('userId', tokenIdentifier).eq('sequence', 2))
        .unique())!
      await ctx.db.delete(row._id)
      const badRetiredId = await ctx.db.insert('learnMeasurementReportFacts', {
        userId: tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: row.createdAt,
        sequence: 2,
        retiredThrough: 5,
        epoch: EPOCH_V1,
        factVersion: LEARN_V2_MEASUREMENT_REPORT_SOURCE_VERSION,
        occurredAt: row.occurredAt,
        fact: { kind: 'scope_retired' },
      })
      return { original: row, badRetiredId }
    })
    const badRetiredState = await t.query(provisioning.readMeasurementAttestationState, { tokenIdentifier })
    expect(badRetiredState.watermark.coverageAudit?.blockingReasons).toContain('invalid_retired_fact_range')
    await t.run(async ctx => {
      await ctx.db.delete(fact2.badRetiredId)
      const { _id: _omitId, _creationTime: _omitTime, ...rest } = fact2.original
      await ctx.db.insert('learnMeasurementReportFacts', rest)
    })

    // Fact occurred after authority.attestedAt rejected.
    await expect(t.mutation(provisioning.attestWatermarkHistoryCoverage, {
      tokenIdentifier,
      authority: makeAuthority({ attestedAt: NOW - 10 }),
      historyCoverage: 'complete',
      expectedSequence: 2,
      expectedSourceVersion: LEARN_V2_MEASUREMENT_REPORT_SOURCE_VERSION,
      evidence: {
        scope: 'owner_report_watermark_coverage',
        expectedDueWorkThrough: NOW,
        evidenceDigest: cleanState.watermark.coverageAudit!.evidenceDigest,
        auditBasis: { mode: 'prospective_source_verified', backfillClaimed: false },
      },
    })).rejects.toThrow('due_work_coverage_in_future')

    // Duplicate watermark rows fail closed.
    const dupWmId = await t.run(async ctx => {
      const first = (await ctx.db.get(seeded.watermarkId))!
      const { _id: _omitId, _creationTime: _omitTime, ...rest } = first
      return await ctx.db.insert('learnMeasurementSourceWatermarks', rest)
    })
    const ambigWm = await t.query(provisioning.readMeasurementAttestationState, { tokenIdentifier })
    expect(ambigWm.watermark.status).toBe('ambiguous')
    await expect(t.mutation(provisioning.attestWatermarkHistoryCoverage, {
      tokenIdentifier,
      authority: makeAuthority(),
      historyCoverage: 'unknown',
      expectedSequence: 2,
      expectedSourceVersion: LEARN_V2_MEASUREMENT_REPORT_SOURCE_VERSION,
      reasonCode: 'ambiguous_check',
    })).rejects.toThrow('ambiguous_watermark_rows')
    await t.run(ctx => ctx.db.delete(dupWmId))
  })

  test('rejects unsealed legacy attempts omitting kind/masteryStateAfter or recording retained/independent results, users.hasRetiringPilot, and stray retiredThrough on non-scope_retired facts', async () => {
    const { t, tokenIdentifier } = await setupLearner()
    await seedCleanWatermarkWithFacts(t, tokenIdentifier, { dueWorkThrough: NOW, factCount: 2 })
    const { objectiveId } = await seedScopedStructure(t, tokenIdentifier, NOW)

    // P1-4: every unsealed legacy masteryAttempt variant that is not a non-independent/non-retained calibration must block.
    for (const [label, fields] of [
      ['omitted kind and omitted masteryStateAfter', { idempotencyKey: 'legacy-no-kind' }],
      ['independent_application omitting masteryStateAfter', { idempotencyKey: 'legacy-ind-no-state', kind: 'independent_application' as const }],
      ['retained_transfer omitting masteryStateAfter', { idempotencyKey: 'legacy-ret-transfer', kind: 'retained_transfer' as const }],
      ['calibration with masteryStateAfter retained', { idempotencyKey: 'legacy-cal-ret-state', kind: 'calibration' as const, masteryStateAfter: 'retained' as const }],
      ['calibration with result independent', { idempotencyKey: 'legacy-cal-ind-result', kind: 'calibration' as const, result: 'independent' }],
      ['calibration with result retained', { idempotencyKey: 'legacy-cal-ret-result', kind: 'calibration' as const, result: 'retained' }],
    ] as const) {
      const attemptId = await t.run(ctx => ctx.db.insert('masteryAttempts', {
        userId: tokenIdentifier,
        objectiveId,
        attemptedAt: NOW - 50,
        ...fields,
      }))
      const state = await t.query(provisioning.readMeasurementAttestationState, { tokenIdentifier })
      expect(state.watermark.coverageAudit?.blockingReasons, label).toContain('legacy_independent_attempt_present')
      await expect(t.mutation(provisioning.attestWatermarkHistoryCoverage, {
        tokenIdentifier,
        authority: makeAuthority(),
        historyCoverage: 'complete',
        expectedSequence: 2,
        expectedSourceVersion: LEARN_V2_MEASUREMENT_REPORT_SOURCE_VERSION,
        evidence: {
          scope: 'owner_report_watermark_coverage',
          expectedDueWorkThrough: NOW,
          evidenceDigest: state.watermark.coverageAudit!.evidenceDigest,
          auditBasis: { mode: 'prospective_source_verified', backfillClaimed: false },
        },
      })).rejects.toThrow('legacy_independent_attempt_present')
      await t.run(ctx => ctx.db.delete(attemptId))
    }

    // Positive control: unsealed calibration attempt without independent/retained outcome does not block.
    const benignCalibrationId = await t.run(ctx => ctx.db.insert('masteryAttempts', {
      userId: tokenIdentifier,
      objectiveId,
      attemptedAt: NOW - 50,
      idempotencyKey: 'benign-calibration-attempt',
      kind: 'calibration',
      masteryStateAfter: 'learning',
    }))
    const benignState = await t.query(provisioning.readMeasurementAttestationState, { tokenIdentifier })
    expect(benignState.watermark.coverageAudit?.eligibleForComplete).toBe(true)
    await t.run(ctx => ctx.db.delete(benignCalibrationId))

    // P2-6a: in-flight pilot retirement on users.hasRetiringPilot blocks even when watermark.hasRetiringPilot is unset.
    await t.run(async ctx => {
      const user = (await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', tokenIdentifier)).unique())!
      await ctx.db.patch(user._id, { hasRetiringPilot: true })
    })
    const userRetiringState = await t.query(provisioning.readMeasurementAttestationState, { tokenIdentifier })
    expect(userRetiringState.watermark.hasRetiringPilot).toBe(true)
    expect(userRetiringState.watermark.coverageAudit?.blockingReasons).toContain('watermark_pilot_retiring')
    await expect(t.mutation(provisioning.attestWatermarkHistoryCoverage, {
      tokenIdentifier,
      authority: makeAuthority(),
      historyCoverage: 'complete',
      expectedSequence: 2,
      expectedSourceVersion: LEARN_V2_MEASUREMENT_REPORT_SOURCE_VERSION,
      evidence: {
        scope: 'owner_report_watermark_coverage',
        expectedDueWorkThrough: NOW,
        evidenceDigest: userRetiringState.watermark.coverageAudit!.evidenceDigest,
        auditBasis: { mode: 'prospective_source_verified', backfillClaimed: false },
      },
    })).rejects.toThrow('watermark_pilot_retiring')
    await t.run(async ctx => {
      const user = (await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', tokenIdentifier)).unique())!
      await ctx.db.patch(user._id, { hasRetiringPilot: undefined })
    })

    // P2-6b: stray retiredThrough on a non-scope_retired fact blocks with invalid_retired_fact_range.
    const fact1Id = await t.run(async ctx => {
      const row = (await ctx.db
        .query('learnMeasurementReportFacts')
        .withIndex('by_userId_and_sequence', q => q.eq('userId', tokenIdentifier).eq('sequence', 1))
        .unique())!
      await ctx.db.patch(row._id, { retiredThrough: 1 })
      return row._id
    })
    const strayRetiredState = await t.query(provisioning.readMeasurementAttestationState, { tokenIdentifier })
    expect(strayRetiredState.watermark.coverageAudit?.blockingReasons).toContain('invalid_retired_fact_range')
    await expect(t.mutation(provisioning.attestWatermarkHistoryCoverage, {
      tokenIdentifier,
      authority: makeAuthority(),
      historyCoverage: 'complete',
      expectedSequence: 2,
      expectedSourceVersion: LEARN_V2_MEASUREMENT_REPORT_SOURCE_VERSION,
      evidence: {
        scope: 'owner_report_watermark_coverage',
        expectedDueWorkThrough: NOW,
        evidenceDigest: strayRetiredState.watermark.coverageAudit!.evidenceDigest,
        auditBasis: { mode: 'prospective_source_verified', backfillClaimed: false },
      },
    })).rejects.toThrow('invalid_retired_fact_range')
    await t.run(ctx => ctx.db.patch(fact1Id, { retiredThrough: undefined }))
  })

  test('rejects sealed V2 independent/retained masteryAttempts missing score or independent_claim_v2 report facts, and accepts valid recorded pairs', async () => {
    const { t, tokenIdentifier } = await setupLearner()
    const seeded = await seedCleanWatermarkWithFacts(t, tokenIdentifier, { dueWorkThrough: NOW, factCount: 1 })

    const fixtures = await t.run(async ctx => {
      const storage = await seedMeasurementStorage(ctx, 'https://other.example|template-v2-attempt-facts')
      const templateResponse = (await ctx.db.get(storage.rows.learnResponses))!
      const { _id: _omitRespId, _creationTime: _omitRespTime, ...respRest } = templateResponse
      const submissionId = await ctx.db.insert('learnResponses', {
        ...respRest,
        userId: tokenIdentifier,
        createdAt: NOW - 200,
        acceptedAt: NOW - 200,
      })
      const templateExec = (await ctx.db.get(storage.rows.learnScoringExecutions))!
      const { _id: _omitExecId, _creationTime: _omitExecTime, ...execRest } = templateExec
      const executionId = await ctx.db.insert('learnScoringExecutions', {
        ...execRest,
        userId: tokenIdentifier,
        submissionId,
        createdAt: NOW - 150,
      })
      const attemptId = await ctx.db.insert('masteryAttempts', {
        userId: tokenIdentifier,
        blueprintRevisionId: seeded.blueprintRevisionId,
        objectiveId: seeded.objectiveId,
        submissionId,
        kind: 'independent_application',
        idempotencyKey: 'v2-sealed-independent-1',
        serverScorePercent: 92,
        masteryStateAfter: 'independent',
        attemptedAt: NOW - 100,
        acceptedAt: NOW - 200,
        scoreCommittedAt: NOW - 100,
      })
      return { submissionId, executionId, attemptId, caseId: storage.rows.learnAssessmentCases }
    })

    const makeScoreFactSnapshot = (scoreCommittedAt: number) => ({
      submissionId: fixtures.submissionId,
      attemptId: fixtures.attemptId,
      executionId: fixtures.executionId,
      kind: 'independent_application' as const,
      acceptedAt: NOW - 200,
      scoreCommittedAt,
      scorePercent: 92,
      thresholdPercent: 80 as const,
      caseId: fixtures.caseId,
      itemId: null,
      familyRevision: null,
      formLabel: null,
      scoringKind: 'deterministic' as const,
      configurationDigest: `sha256:${'a'.repeat(64)}`,
      scorerVersion: 'scorer.v1',
      observedModel: null,
      observedUpstream: null,
      identityVersion: 'identity.v1',
      identityStatus: 'deterministic' as const,
      comparisonContractDigest: `sha256:${'b'.repeat(64)}`,
      supportManifestDigest: `sha256:${'c'.repeat(64)}`,
      assistanceState: 'unassisted' as const,
      assistancePolicyVersion: 'learn-v2.assistance.v1',
      validityStatus: 'valid' as const,
      exclusionReasons: [],
      measurementEligible: true,
      masteryEligible: true,
      evidenceAvailable: true,
      pasteObserved: false,
      focusLossObserved: false,
      instrumentationVersion: 'instrumentation.v1',
      masteryStateBefore: 'learning' as const,
      masteryStateAfter: 'independent' as const,
    })

    // 1. Neither score nor independent_claim_v2 fact present -> blocked.
    const stateMissingBoth = await t.query(provisioning.readMeasurementAttestationState, { tokenIdentifier })
    expect(stateMissingBoth.watermark.coverageAudit?.eligibleForComplete).toBe(false)
    expect(stateMissingBoth.watermark.coverageAudit?.blockingReasons).toContain('unrecorded_independent_attempt_present')
    await expect(t.mutation(provisioning.attestWatermarkHistoryCoverage, {
      tokenIdentifier,
      authority: makeAuthority(),
      historyCoverage: 'complete',
      expectedSequence: 1,
      expectedSourceVersion: LEARN_V2_MEASUREMENT_REPORT_SOURCE_VERSION,
      evidence: {
        scope: 'owner_report_watermark_coverage',
        expectedDueWorkThrough: NOW,
        evidenceDigest: stateMissingBoth.watermark.coverageAudit!.evidenceDigest,
        auditBasis: { mode: 'prospective_source_verified', backfillClaimed: false },
      },
    })).rejects.toThrow('unrecorded_independent_attempt_present')

    // 2. Add only the score fact (missing independent_claim_v2) -> still blocked.
    const scoreFactId = await t.run(async ctx => {
      const id = await ctx.db.insert('learnMeasurementReportFacts', {
        userId: tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: NOW - 100,
        learningVoidId: seeded.learningVoidId,
        sequence: 2,
        epoch: EPOCH_V1,
        factVersion: LEARN_V2_MEASUREMENT_REPORT_SOURCE_VERSION,
        occurredAt: NOW - 100,
        fact: {
          kind: 'score',
          submissionId: fixtures.submissionId,
          attemptId: fixtures.attemptId,
          executionId: fixtures.executionId,
          scorePercent: 92,
          scoreCommittedAt: NOW - 100,
          snapshot: makeScoreFactSnapshot(NOW - 100),
        },
      })
      await ctx.db.patch(seeded.watermarkId, { sequence: 2 })
      return id
    })
    const stateMissingClaim = await t.query(provisioning.readMeasurementAttestationState, { tokenIdentifier })
    expect(stateMissingClaim.watermark.coverageAudit?.eligibleForComplete).toBe(false)
    expect(stateMissingClaim.watermark.coverageAudit?.blockingReasons).toContain('unrecorded_independent_attempt_present')
    await expect(t.mutation(provisioning.attestWatermarkHistoryCoverage, {
      tokenIdentifier,
      authority: makeAuthority(),
      historyCoverage: 'complete',
      expectedSequence: 2,
      expectedSourceVersion: LEARN_V2_MEASUREMENT_REPORT_SOURCE_VERSION,
      evidence: {
        scope: 'owner_report_watermark_coverage',
        expectedDueWorkThrough: NOW,
        evidenceDigest: stateMissingClaim.watermark.coverageAudit!.evidenceDigest,
        auditBasis: { mode: 'prospective_source_verified', backfillClaimed: false },
      },
    })).rejects.toThrow('unrecorded_independent_attempt_present')

    // 3. Replace score fact with only independent_claim_v2 (missing score) -> still blocked.
    const claimFactPayload = {
      userId: tokenIdentifier,
      storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
      createdAt: NOW - 90,
      learningVoidId: seeded.learningVoidId,
      epoch: EPOCH_V1,
      factVersion: LEARN_V2_MEASUREMENT_REPORT_SOURCE_VERSION,
      occurredAt: NOW - 90,
      fact: {
        kind: 'independent_claim_v2' as const,
        version: LEARN_V2_FIRST_INDEPENDENT_CLAIM_VERSION,
        claimKey: `v2:${seeded.blueprintRevisionId}:${seeded.objectiveId}`,
        claimSequence: 1 as const,
        basisAttemptId: fixtures.attemptId,
        masteryRecordRevision: 1,
        firstIndependentAt: NOW - 100,
        firstIndependentLocalDate: '2026-12-08',
        firstIndependentTimezone: 'UTC',
        transitionVersion: 'learn-v2.mastery-transition.v1' as const,
        claimFactSequence: 2,
        blueprintRevisionId: seeded.blueprintRevisionId,
        objectiveId: seeded.objectiveId,
        stratum: {
          epoch: EPOCH_V1,
          baselineSha: 'b'.repeat(40),
          cohortVersion: 'cohort.v1',
          flow: 'v2_today' as const,
          entryPoint: 'today',
          depth: 'working' as const,
        },
        policyPins: {
          assistancePolicyVersion: 'learn-v2.assistance.v1',
          validityPolicyVersion: 'learn-v2.validity.v1',
          thresholdVersion: 'learn-v2.threshold.v1',
          thresholdPercent: 80 as const,
        },
        firstSlot: { kind: 'unresolved' as const, reason: 'pending_delayed_check' },
      },
    }
    await t.run(async ctx => {
      await ctx.db.delete(scoreFactId)
      await ctx.db.insert('learnMeasurementReportFacts', { ...claimFactPayload, sequence: 2 })
    })
    const stateMissingScore = await t.query(provisioning.readMeasurementAttestationState, { tokenIdentifier })
    expect(stateMissingScore.watermark.coverageAudit?.eligibleForComplete).toBe(false)
    expect(stateMissingScore.watermark.coverageAudit?.blockingReasons).toContain('unrecorded_independent_attempt_present')
    await expect(t.mutation(provisioning.attestWatermarkHistoryCoverage, {
      tokenIdentifier,
      authority: makeAuthority(),
      historyCoverage: 'complete',
      expectedSequence: 2,
      expectedSourceVersion: LEARN_V2_MEASUREMENT_REPORT_SOURCE_VERSION,
      evidence: {
        scope: 'owner_report_watermark_coverage',
        expectedDueWorkThrough: NOW,
        evidenceDigest: stateMissingScore.watermark.coverageAudit!.evidenceDigest,
        auditBasis: { mode: 'prospective_source_verified', backfillClaimed: false },
      },
    })).rejects.toThrow('unrecorded_independent_attempt_present')

    // 4. Add matching score fact alongside independent_claim_v2 -> now eligible and attestation succeeds.
    await t.run(async ctx => {
      await ctx.db.insert('learnMeasurementReportFacts', {
        userId: tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: NOW - 80,
        learningVoidId: seeded.learningVoidId,
        sequence: 3,
        epoch: EPOCH_V1,
        factVersion: LEARN_V2_MEASUREMENT_REPORT_SOURCE_VERSION,
        occurredAt: NOW - 80,
        fact: {
          kind: 'score',
          submissionId: fixtures.submissionId,
          attemptId: fixtures.attemptId,
          executionId: fixtures.executionId,
          scorePercent: 92,
          scoreCommittedAt: NOW - 80,
          snapshot: makeScoreFactSnapshot(NOW - 80),
        },
      })
      await ctx.db.patch(seeded.watermarkId, { sequence: 3 })
    })
    const stateRecorded = await t.query(provisioning.readMeasurementAttestationState, { tokenIdentifier })
    expect(stateRecorded.watermark.coverageAudit?.eligibleForComplete).toBe(true)
    const attested = await t.mutation(provisioning.attestWatermarkHistoryCoverage, {
      tokenIdentifier,
      authority: makeAuthority(),
      historyCoverage: 'complete',
      expectedSequence: 3,
      expectedSourceVersion: LEARN_V2_MEASUREMENT_REPORT_SOURCE_VERSION,
      evidence: {
        scope: 'owner_report_watermark_coverage',
        expectedDueWorkThrough: NOW,
        evidenceDigest: stateRecorded.watermark.coverageAudit!.evidenceDigest,
        auditBasis: { mode: 'prospective_source_verified', backfillClaimed: false },
      },
    })
    expect(attested).toMatchObject({ status: 'updated', historyCoverage: 'complete', sequence: 3 })
  })

  test('readMeasurementAttestationState and attestWatermarkHistoryCoverage both fail closed on future dueWorkThrough and future fact occurredAt', async () => {
    const { t, tokenIdentifier } = await setupLearner()
    const seeded = await seedCleanWatermarkWithFacts(t, tokenIdentifier, { dueWorkThrough: NOW + 1_000, factCount: 2 })

    // Future dueWorkThrough must fail closed in read audit (matching mutation behavior).
    const futureDueState = await t.query(provisioning.readMeasurementAttestationState, { tokenIdentifier })
    expect(futureDueState.watermark.coverageAudit?.eligibleForComplete).toBe(false)
    expect(futureDueState.watermark.coverageAudit?.blockingReasons).toContain('due_work_coverage_in_future')
    await expect(t.mutation(provisioning.attestWatermarkHistoryCoverage, {
      tokenIdentifier,
      authority: makeAuthority(),
      historyCoverage: 'complete',
      expectedSequence: 2,
      expectedSourceVersion: LEARN_V2_MEASUREMENT_REPORT_SOURCE_VERSION,
      evidence: {
        scope: 'owner_report_watermark_coverage',
        expectedDueWorkThrough: NOW + 1_000,
        evidenceDigest: futureDueState.watermark.coverageAudit!.evidenceDigest,
        auditBasis: { mode: 'prospective_source_verified', backfillClaimed: false },
      },
    })).rejects.toThrow('due_work_coverage_in_future')

    // Future fact occurredAt (even when dueWorkThrough is reset to NOW) must fail closed in read audit and mutation.
    await t.run(async ctx => {
      await ctx.db.patch(seeded.watermarkId, { dueWorkThrough: NOW })
      const fact2 = (await ctx.db
        .query('learnMeasurementReportFacts')
        .withIndex('by_userId_and_sequence', q => q.eq('userId', tokenIdentifier).eq('sequence', 2))
        .unique())!
      await ctx.db.patch(fact2._id, { occurredAt: NOW + 500 })
    })
    const futureFactState = await t.query(provisioning.readMeasurementAttestationState, { tokenIdentifier })
    expect(futureFactState.watermark.coverageAudit?.eligibleForComplete).toBe(false)
    expect(futureFactState.watermark.coverageAudit?.blockingReasons).toContain('watermark_fact_after_attestation')
    await expect(t.mutation(provisioning.attestWatermarkHistoryCoverage, {
      tokenIdentifier,
      authority: makeAuthority(),
      historyCoverage: 'complete',
      expectedSequence: 2,
      expectedSourceVersion: LEARN_V2_MEASUREMENT_REPORT_SOURCE_VERSION,
      evidence: {
        scope: 'owner_report_watermark_coverage',
        expectedDueWorkThrough: NOW,
        evidenceDigest: futureFactState.watermark.coverageAudit!.evidenceDigest,
        auditBasis: { mode: 'prospective_source_verified', backfillClaimed: false },
      },
    })).rejects.toThrow(futureFactState.watermark.coverageAudit!.blockingReasons[0]!)
  })
})

describe('Authorization boundaries, conservative downgrade, idempotency, and failure recovery', () => {
  test('enforces self-attestation, stale timestamps, deletion tombstones, and ambiguous rows', async () => {
    const { t, tokenIdentifier } = await setupLearner()

    // Even a registered designated operator cannot self-attest their own learner account.
    LEARN_MEASUREMENT_ATTESTATION_OPERATORS.push({
      operatorPrincipal: tokenIdentifier,
      operatorRole: 'designated_provisioning_operator',
      authorizationRef: DEFAULT_AUTHORIZATION_REF,
    })
    await expect(t.mutation(provisioning.provisionAssessmentCatalog, {
      tokenIdentifier,
      authority: makeAuthority({
        operatorPrincipal: tokenIdentifier,
        operatorRole: 'designated_provisioning_operator',
      }),
      instrumentationEpoch: EPOCH_V1,
      historyBasisVersion: BASIS_V1,
      historyCoverageWatermark: WATERMARK_V1,
      measurementCapability: { enabled: false },
    })).rejects.toThrow('self_attestation_denied')

    // Future attestation timestamp rejected.
    await expect(t.mutation(provisioning.provisionAssessmentCatalog, {
      tokenIdentifier,
      authority: makeAuthority({ attestedAt: NOW + 1 }),
      instrumentationEpoch: EPOCH_V1,
      historyBasisVersion: BASIS_V1,
      historyCoverageWatermark: WATERMARK_V1,
      measurementCapability: { enabled: false },
    })).rejects.toThrow('attestation_timestamp_in_future')

    // Stale attestation timestamp (> 24h) rejected.
    await expect(t.mutation(provisioning.provisionAssessmentCatalog, {
      tokenIdentifier,
      authority: makeAuthority({ attestedAt: NOW - LEARN_MEASUREMENT_ATTESTATION_MAX_AGE_MS - 1 }),
      instrumentationEpoch: EPOCH_V1,
      historyBasisVersion: BASIS_V1,
      historyCoverageWatermark: WATERMARK_V1,
      measurementCapability: { enabled: false },
    })).rejects.toThrow('attestation_stale')

    // Owner operator succeeds.
    const created = await t.mutation(provisioning.provisionAssessmentCatalog, {
      tokenIdentifier,
      authority: makeAuthority({ operatorPrincipal: OWNER_OPERATOR, operatorRole: 'owner_operator' }),
      instrumentationEpoch: EPOCH_V1,
      historyBasisVersion: BASIS_V1,
      historyCoverageWatermark: WATERMARK_V1,
      measurementCapability: { enabled: false },
    })
    expect(created.status).toBe('created')

    // Duplicate catalog row fails closed.
    const dupId = await t.run(async ctx => {
      const first = (await ctx.db.get(created.catalogId))!
      const { _id: _omitId, _creationTime: _omitTime, ...rest } = first
      return await ctx.db.insert('learnAssessmentCatalogs', rest)
    })
    const ambigState = await t.query(provisioning.readMeasurementAttestationState, { tokenIdentifier })
    expect(ambigState.catalog.status).toBe('ambiguous')
    await expect(t.mutation(provisioning.setLearnerMeasurementCapability, {
      tokenIdentifier,
      authority: makeAuthority(),
      enabled: true,
      expectedCatalogRevision: 1,
    })).rejects.toThrow('ambiguous_catalog_rows')
    await t.run(ctx => ctx.db.delete(dupId))

    // Account deletion tombstone blocks all mutations.
    await t.run(async ctx => {
      await ctx.db.insert('accountDeletionJobs', {
        userId: tokenIdentifier,
        status: 'active',
        phase: 'learnV2',
        startedAt: NOW,
        updatedAt: NOW,
      })
    })
    await expect(t.mutation(provisioning.setLearnerMeasurementCapability, {
      tokenIdentifier,
      authority: makeAuthority(),
      enabled: true,
      expectedCatalogRevision: 1,
    })).rejects.toThrow('account_deletion_active')
  })

  test('conservative watermark downgrade invalidates sealed reports without touching catalog, and failure recovery succeeds via registered internal endpoints', async () => {
    const { t, tokenIdentifier } = await setupLearner()
    const seeded = await seedCleanWatermarkWithFacts(t, tokenIdentifier, { dueWorkThrough: NOW, factCount: 1 })

    // Provision + attest catalog (rev 1 -> 2).
    await t.mutation(provisioning.provisionAssessmentCatalog, {
      tokenIdentifier,
      authority: makeAuthority(),
      instrumentationEpoch: EPOCH_V1,
      historyBasisVersion: BASIS_V1,
      historyCoverageWatermark: WATERMARK_V1,
      measurementCapability: { enabled: true },
    })
    const state1 = await t.query(provisioning.readMeasurementAttestationState, { tokenIdentifier })
    await t.mutation(provisioning.attestCatalogHistoryCompleteness, {
      tokenIdentifier,
      authority: makeAuthority(),
      historyCompleteness: 'prospective_complete',
      expectedCatalogRevision: 1,
      evidence: {
        scope: 'owner_prospective_history',
        instrumentationEpoch: EPOCH_V1,
        historyBasisVersion: BASIS_V1,
        historyCoverageWatermark: WATERMARK_V1,
        prospectiveCutoffAt: NOW,
        evidenceDigest: state1.catalog.prospectiveAudit!.evidenceDigest,
        auditBasis: { mode: 'prospective_only', backfillClaimed: false, emptyCatalogAssumedClean: false },
      },
    })

    // Simulate a concurrent fact append advancing sequence 1 -> 2; stale sequence fails cleanly.
    const staleWmDigest = state1.watermark.coverageAudit!.evidenceDigest
    await t.run(async ctx => {
      await appendLearnMeasurementFact(ctx, tokenIdentifier, {
        epoch: EPOCH_V1,
        occurredAt: NOW,
        learningVoidId: seeded.learningVoidId,
        fact: {
          kind: 'enrollment',
          assignmentId: seeded.assignmentId,
          recordRevision: 2,
          status: 'not_admitted',
          snapshot: {
            status: 'not_admitted',
            protocolStatus: 'protocol_not_frozen',
            epoch: EPOCH_V1,
            baselineSha: 'b'.repeat(40),
            cohortVersion: 'cohort.v1',
            flow: 'v2_today',
            entryPoint: 'today',
            depth: 'working',
            familyId: null,
            familyRevision: null,
            familyValidationStatus: 'unknown',
            equivalenceVersion: null,
            responseKind: null,
            scorerConfiguration: null,
            protocolVersion: null,
            enrollmentAt: null,
            timezone: null,
            anchorAt: null,
            anchorKind: null,
            historyStatus: 'prospectively_unexposed',
            allocationOrder: null,
            assignedDay7: false,
            assignedDay30: false,
            sourceCoverage: 'unknown',
          },
        },
      })
    })

    await expect(t.mutation(provisioning.attestWatermarkHistoryCoverage, {
      tokenIdentifier,
      authority: makeAuthority(),
      historyCoverage: 'complete',
      expectedSequence: 1,
      expectedSourceVersion: LEARN_V2_MEASUREMENT_REPORT_SOURCE_VERSION,
      evidence: {
        scope: 'owner_report_watermark_coverage',
        expectedDueWorkThrough: NOW,
        evidenceDigest: staleWmDigest,
        auditBasis: { mode: 'prospective_source_verified', backfillClaimed: false },
      },
    })).rejects.toThrow('watermark_sequence_conflict')

    // Recover through registered readMeasurementAttestationState + retry -> succeeds.
    const recoveredState = await t.query(provisioning.readMeasurementAttestationState, { tokenIdentifier })
    expect(recoveredState.watermark.sequence).toBe(2)
    const wmComplete = await t.mutation(provisioning.attestWatermarkHistoryCoverage, {
      tokenIdentifier,
      authority: makeAuthority(),
      historyCoverage: 'complete',
      expectedSequence: 2,
      expectedSourceVersion: LEARN_V2_MEASUREMENT_REPORT_SOURCE_VERSION,
      evidence: {
        scope: 'owner_report_watermark_coverage',
        expectedDueWorkThrough: NOW,
        evidenceDigest: recoveredState.watermark.coverageAudit!.evidenceDigest,
        auditBasis: { mode: 'prospective_source_verified', backfillClaimed: false },
      },
    })
    expect(wmComplete.status).toBe('updated')
    expect(wmComplete.historyCoverage).toBe('complete')

    // Replay of identical watermark attestation even after clock moves forward is a clean zero-write no-op.
    vi.setSystemTime(NOW + 5_000)
    const wmReplay = await t.mutation(async ctx => ({
      result: await ctx.runMutation(provisioning.attestWatermarkHistoryCoverage, {
        tokenIdentifier,
        authority: makeAuthority({ attestedAt: NOW + 5_000 }),
        historyCoverage: 'complete',
        expectedSequence: 2,
        expectedSourceVersion: LEARN_V2_MEASUREMENT_REPORT_SOURCE_VERSION,
        evidence: {
          scope: 'owner_report_watermark_coverage',
          expectedDueWorkThrough: NOW,
          evidenceDigest: recoveredState.watermark.coverageAudit!.evidenceDigest,
          auditBasis: { mode: 'prospective_source_verified', backfillClaimed: false },
        },
      }),
      metrics: await ctx.meta.getTransactionMetrics(),
    }))
    expect(wmReplay.result.status).toBe('unchanged')
    expect(wmReplay.metrics.documentsWritten.used).toBe(0)

    // Create a sealed report run pinning watermark.historyCoverage = 'complete'.
    const reportRunId = await t.run(async ctx => {
      const runId = await ctx.db.insert('learnMeasurementReportRuns', {
        userId: OWNER_OPERATOR,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: NOW + 5_000,
        cohortVersion: 'cohort.v1',
        epoch: EPOCH_V1,
        protocolVersion: 'protocol.v1',
        baselineSha: 'b'.repeat(40),
        reportVersion: LEARN_V2_MEASUREMENT_REPORT_VERSION,
        queryVersion: LEARN_V2_MEASUREMENT_REPORT_QUERY_VERSION,
        adapterVersion: 'learn-v2.report-adapter.v1',
        codeVersion: LEARN_V2_MEASUREMENT_REPORT_CODE_VERSION,
        rosterDigest: `sha256:${'1'.repeat(64)}`,
        cutoff: NOW,
        enrollmentStartAt: NOW - 86_400_000,
        enrollmentEndAt: NOW,
        status: 'sealed',
        extractionStartedAt: NOW + 5_000,
        extractionEndedAt: NOW + 5_000,
        sourceCoverage: 'complete',
        rowCount: 1,
        inputBytes: 128,
        bootstrapSeed: `sha256:${'2'.repeat(64)}`,
        bootstrapReplicates: 10_000,
      })
      const snapshot = await readLearnMeasurementWatermarkSnapshot(ctx, tokenIdentifier, runId)
      await ctx.db.insert('learnMeasurementReportRows', {
        userId: tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: NOW + 5_000,
        reportRunId: runId,
        sequence: 1,
        sourceWatermark: 2,
        sourceVersion: LEARN_V2_MEASUREMENT_REPORT_SOURCE_VERSION,
        rowKind: 'owner_watermark',
        snapshot,
        facts: {
          disposition: 'owner_watermark',
          coldScorePercent: null,
          delayedScorePercent: null,
          claimKey: null,
          claimSequence: null,
          checkSequence: null,
          admitted: false,
          matured: false,
          valid: false,
        },
      })
      return runId
    })

    const approval: LearnReportApproval = {
      tokenIdentifier: OWNER_OPERATOR,
      principalBindingVersion: 'binding.v1',
      grantVersion: 'grant.v1',
      cohortVersion: 'cohort.v1',
      epoch: EPOCH_V1,
      protocolVersion: 'protocol.v1',
      baselineSha: 'b'.repeat(40),
      frozenAt: NOW - 86_400_000,
      owners: [tokenIdentifier],
      replacementPolicy: { kind: 'secondary_only' },
    }

    // Before downgrade, report run is valid.
    expect(await t.run(async ctx => {
      const run = (await ctx.db.get(reportRunId))!
      return await reportRevocationReason(ctx, run, approval)
    })).toBeNull()

    // Conservative downgrade of watermark invalidates the report run AND leaves catalog completely untouched!
    const downgradedWm = await t.mutation(provisioning.attestWatermarkHistoryCoverage, {
      tokenIdentifier,
      authority: makeAuthority({ attestedAt: NOW + 5_000 }),
      historyCoverage: 'unknown',
      expectedSequence: 2,
      expectedSourceVersion: LEARN_V2_MEASUREMENT_REPORT_SOURCE_VERSION,
      reasonCode: 'coverage_drift_detected',
    })
    expect(downgradedWm).toMatchObject({ status: 'updated', historyCoverage: 'unknown' })

    expect(await t.run(async ctx => {
      const run = (await ctx.db.get(reportRunId))!
      return await reportRevocationReason(ctx, run, approval)
    })).toBe('source_invalidated')

    // Catalog is still prospective_complete at revision 2.
    const stateAfterWmDowngrade = await t.query(provisioning.readMeasurementAttestationState, { tokenIdentifier })
    expect(stateAfterWmDowngrade.catalog.historyCompleteness).toBe('prospective_complete')
    expect(stateAfterWmDowngrade.catalog.catalogRevision).toBe(2)

    // Conservative downgrade of catalog -> unknown (rev 2 -> 3), then recover back to prospective_complete (rev 3 -> 4).
    const downgradedCatalog = await t.mutation(provisioning.attestCatalogHistoryCompleteness, {
      tokenIdentifier,
      authority: makeAuthority({ attestedAt: NOW + 5_000 }),
      historyCompleteness: 'unknown',
      expectedCatalogRevision: 2,
      reasonCode: 'exposure_audit_hold',
    })
    expect(downgradedCatalog).toMatchObject({ status: 'updated', catalogRevision: 3, historyCompleteness: 'unknown' })
    await expect(t.run(ctx => requireMeasurementCapability(ctx, tokenIdentifier))).rejects.toThrow('unknown_history')

    // Re-downgrading catalog is an idempotent zero-write no-op.
    const downgradeReplay = await t.mutation(async ctx => ({
      result: await ctx.runMutation(provisioning.attestCatalogHistoryCompleteness, {
        tokenIdentifier,
        authority: makeAuthority({ attestedAt: NOW + 5_000 }),
        historyCompleteness: 'unknown',
        expectedCatalogRevision: 3,
        reasonCode: 'exposure_audit_hold',
      }),
      metrics: await ctx.meta.getTransactionMetrics(),
    }))
    expect(downgradeReplay.result.status).toBe('unchanged')
    expect(downgradeReplay.result.catalogRevision).toBe(3)
    expect(downgradeReplay.metrics.documentsWritten.used).toBe(0)

    // Re-attest catalog back to prospective_complete through registered endpoints (rev 3 -> 4).
    const stateForReattest = await t.query(provisioning.readMeasurementAttestationState, { tokenIdentifier })
    const reattested = await t.mutation(provisioning.attestCatalogHistoryCompleteness, {
      tokenIdentifier,
      authority: makeAuthority({ attestedAt: NOW + 5_000 }),
      historyCompleteness: 'prospective_complete',
      expectedCatalogRevision: 3,
      evidence: {
        scope: 'owner_prospective_history',
        instrumentationEpoch: EPOCH_V1,
        historyBasisVersion: BASIS_V1,
        historyCoverageWatermark: WATERMARK_V1,
        prospectiveCutoffAt: NOW + 5_000,
        evidenceDigest: stateForReattest.catalog.prospectiveAudit!.evidenceDigest,
        auditBasis: { mode: 'prospective_only', backfillClaimed: false, emptyCatalogAssumedClean: false },
      },
    })
    expect(reattested).toMatchObject({ status: 'updated', catalogRevision: 4, historyCompleteness: 'prospective_complete' })
  })

  test('downgrading watermark complete -> unknown permanently invalidates pre-downgrade sealed runs even after re-attesting complete, while a fresh post-recovery run succeeds', async () => {
    const { t, tokenIdentifier } = await setupLearner()
    await seedCleanWatermarkWithFacts(t, tokenIdentifier, { dueWorkThrough: NOW, factCount: 2 })

    // 1. Attest watermark complete.
    const initialState = await t.query(provisioning.readMeasurementAttestationState, { tokenIdentifier })
    expect(initialState.watermark.coverageAudit?.eligibleForComplete).toBe(true)
    await t.mutation(provisioning.attestWatermarkHistoryCoverage, {
      tokenIdentifier,
      authority: makeAuthority(),
      historyCoverage: 'complete',
      expectedSequence: 2,
      expectedSourceVersion: LEARN_V2_MEASUREMENT_REPORT_SOURCE_VERSION,
      evidence: {
        scope: 'owner_report_watermark_coverage',
        expectedDueWorkThrough: NOW,
        evidenceDigest: initialState.watermark.coverageAudit!.evidenceDigest,
        auditBasis: { mode: 'prospective_source_verified', backfillClaimed: false },
      },
    })

    const approvalDigestValue = `sha256:${'e'.repeat(64)}`
    const approval: LearnReportApproval = {
      tokenIdentifier: OWNER_OPERATOR,
      principalBindingVersion: 'binding.v1',
      grantVersion: 'grant.v1',
      cohortVersion: 'cohort.v1',
      epoch: EPOCH_V1,
      protocolVersion: 'protocol.v1',
      baselineSha: 'b'.repeat(40),
      frozenAt: NOW - 86_400_000,
      owners: [tokenIdentifier],
      replacementPolicy: { kind: 'secondary_only' },
    }

    const seedSealedRun = async (at: number, extraRows = 0) => await t.run(async ctx => {
      const runId = await ctx.db.insert('learnMeasurementReportRuns', {
        userId: OWNER_OPERATOR,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: at,
        cohortVersion: 'cohort.v1',
        epoch: EPOCH_V1,
        protocolVersion: 'protocol.v1',
        baselineSha: 'b'.repeat(40),
        reportVersion: LEARN_V2_MEASUREMENT_REPORT_VERSION,
        queryVersion: LEARN_V2_MEASUREMENT_REPORT_QUERY_VERSION,
        adapterVersion: 'learn-v2.report-adapter.v1',
        codeVersion: LEARN_V2_MEASUREMENT_REPORT_CODE_VERSION,
        rosterDigest: `sha256:${'1'.repeat(64)}`,
        approvalDigest: approvalDigestValue,
        cutoff: NOW,
        enrollmentStartAt: NOW - 86_400_000,
        enrollmentEndAt: NOW,
        status: 'sealed',
        extractionStartedAt: at,
        extractionEndedAt: at,
        sourceCoverage: 'complete',
        rowCount: 1 + extraRows,
        inputBytes: 128,
        bootstrapSeed: `sha256:${'2'.repeat(64)}`,
        bootstrapReplicates: 10_000,
      })
      const snapshot = await readLearnMeasurementWatermarkSnapshot(ctx, tokenIdentifier, runId)
      const pinRowId = await ctx.db.insert('learnMeasurementReportRows', {
        userId: tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: at,
        reportRunId: runId,
        sequence: 1,
        sourceWatermark: 2,
        sourceVersion: LEARN_V2_MEASUREMENT_REPORT_SOURCE_VERSION,
        rowKind: 'owner_watermark',
        snapshot,
        facts: {
          disposition: 'owner_watermark',
          coldScorePercent: null,
          delayedScorePercent: null,
          claimKey: null,
          claimSequence: null,
          checkSequence: null,
          admitted: false,
          matured: false,
          valid: false,
        },
      })
      for (let i = 0; i < extraRows; i++) {
        await ctx.db.insert('learnMeasurementReportRows', {
          userId: tokenIdentifier,
          storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
          createdAt: at,
          reportRunId: runId,
          sequence: 2 + i,
          sourceWatermark: 2,
          sourceVersion: LEARN_V2_MEASUREMENT_REPORT_SOURCE_VERSION,
          rowKind: 'owner_watermark',
          snapshot,
          facts: {
            disposition: 'owner_watermark',
            coldScorePercent: null,
            delayedScorePercent: null,
            claimKey: null,
            claimSequence: null,
            checkSequence: null,
            admitted: false,
            matured: false,
            valid: false,
          },
        })
      }
      return { runId, pinRowId }
    })

    // 2. Seal R1 (with 10 rows total to also exercise multi-batch scheduled draining) and R1b.
    const r1 = await seedSealedRun(NOW + 1_000, 9)
    const r1b = await seedSealedRun(NOW + 2_000)

    expect(await t.run(async ctx => {
      const run1 = (await ctx.db.get(r1.runId))!
      const run1b = (await ctx.db.get(r1b.runId))!
      return [await reportRevocationReason(ctx, run1, approval), await reportRevocationReason(ctx, run1b, approval)]
    })).toEqual([null, null])

    // 3. Downgrade watermark complete -> unknown at NOW + 5_000.
    const downgradeAt = NOW + 5_000
    vi.setSystemTime(downgradeAt)
    const downgraded = await t.mutation(provisioning.attestWatermarkHistoryCoverage, {
      tokenIdentifier,
      authority: makeAuthority({ attestedAt: downgradeAt }),
      historyCoverage: 'unknown',
      expectedSequence: 2,
      expectedSourceVersion: LEARN_V2_MEASUREMENT_REPORT_SOURCE_VERSION,
      reasonCode: 'coverage_drift_detected',
    })
    expect(downgraded).toMatchObject({ status: 'updated', historyCoverage: 'unknown' })

    // Even before scheduled batch draining finishes, both R1 and R1b are already invalidated/revoked.
    expect(await t.run(async ctx => {
      const run1 = (await ctx.db.get(r1.runId))!
      const run1b = (await ctx.db.get(r1b.runId))!
      return [await reportRevocationReason(ctx, run1, approval), await reportRevocationReason(ctx, run1b, approval)]
    })).toEqual(['source_invalidated', 'source_invalidated'])

    // Drain scheduled invalidateReportRows continuation so every pre-downgrade row and run is marked stale.
    await t.finishAllScheduledFunctions(vi.runAllTimers)

    // 4. Advance clock and re-attest watermark unknown -> complete (watermark.reportRevokedAt was NOT set).
    const recoverAt = NOW + 10_000
    vi.setSystemTime(recoverAt)
    const beforeRecover = await t.query(provisioning.readMeasurementAttestationState, { tokenIdentifier })
    expect(beforeRecover.watermark.revoked).toBe(false)
    expect(beforeRecover.watermark.coverageAudit?.eligibleForComplete).toBe(true)

    const reattestedWm = await t.mutation(provisioning.attestWatermarkHistoryCoverage, {
      tokenIdentifier,
      authority: makeAuthority({ attestedAt: recoverAt }),
      historyCoverage: 'complete',
      expectedSequence: 2,
      expectedSourceVersion: LEARN_V2_MEASUREMENT_REPORT_SOURCE_VERSION,
      evidence: {
        scope: 'owner_report_watermark_coverage',
        expectedDueWorkThrough: NOW,
        evidenceDigest: beforeRecover.watermark.coverageAudit!.evidenceDigest,
        auditBasis: { mode: 'prospective_source_verified', backfillClaimed: false },
      },
    })
    expect(reattestedWm).toMatchObject({ status: 'updated', historyCoverage: 'complete' })

    // 5. Prove R1 and R1b stay permanently stale/invalidated and ineligible for fallbackSeal even after re-attesting complete.
    const postRecoverCheck = await t.run(async ctx => {
      const run1 = (await ctx.db.get(r1.runId))!
      const run1b = (await ctx.db.get(r1b.runId))!
      const rows = await ctx.db
        .query('learnMeasurementReportRows')
        .withIndex('by_userId', q => q.eq('userId', tokenIdentifier))
        .collect()
      const fallbackCandidates = await ctx.db
        .query('learnMeasurementReportRuns')
        .withIndex('by_userId_cohort_epoch_approvalDigest_status_range_code_cutoff', q =>
          q.eq('userId', OWNER_OPERATOR)
            .eq('cohortVersion', 'cohort.v1')
            .eq('epoch', EPOCH_V1)
            .eq('approvalDigest', approvalDigestValue)
            .eq('status', 'sealed')
            .eq('enrollmentStartAt', NOW - 86_400_000)
            .eq('enrollmentEndAt', NOW)
            .eq('codeVersion', LEARN_V2_MEASUREMENT_REPORT_CODE_VERSION)
            .lte('cutoff', NOW),
        )
        .collect()
      return {
        run1Status: run1.status,
        run1Reason: run1.reasonCode,
        run1bStatus: run1b.status,
        run1bReason: run1b.reasonCode,
        revocation1: await reportRevocationReason(ctx, run1, approval),
        revocation1b: await reportRevocationReason(ctx, run1b, approval),
        allRowsInvalidatedAtDowngrade: rows.every(row => row.invalidatedAt === downgradeAt),
        fallbackCandidateIds: fallbackCandidates.map(row => row._id),
      }
    })
    expect(postRecoverCheck).toEqual({
      run1Status: 'stale',
      run1Reason: 'source_invalidated',
      run1bStatus: 'stale',
      run1bReason: 'source_invalidated',
      revocation1: 'source_invalidated',
      revocation1b: 'source_invalidated',
      allRowsInvalidatedAtDowngrade: true,
      fallbackCandidateIds: [],
    })

    // 6. A freshly sealed run R2 after recovery succeeds and is eligible as a sealed manifest/fallback.
    const r2 = await seedSealedRun(recoverAt)
    expect(await t.run(async ctx => {
      const run2 = (await ctx.db.get(r2.runId))!
      return await reportRevocationReason(ctx, run2, approval)
    })).toBeNull()
  })

  test('readMeasurementAttestationState is strictly payload-free and never leaks prompts, responses, keys, or learner prose', async () => {
    const { t, tokenIdentifier } = await setupLearner()
    const promptCanary = 'SECRET_MEASUREMENT_PROMPT_CANARY_999'
    const responseCanary = 'SECRET_LEARNER_RESPONSE_PROSE_888'
    const keyCanary = 'SECRET_ANSWER_KEY_RUBRIC_777'

    await t.run(async ctx => {
      const seeded = await seedMeasurementStorage(ctx, tokenIdentifier)
      await ctx.db.patch(seeded.rows.learnMeasurementItems, { prompt: promptCanary })
      await ctx.db.patch(seeded.rows.learnMeasurementScoringSpecs, { referenceSolution: keyCanary })
      await ctx.db.patch(seeded.rows.learnResponseBodies, { payload: { kind: 'text', text: responseCanary } })
    })

    const state = await t.query(provisioning.readMeasurementAttestationState, { tokenIdentifier })
    const serialized = JSON.stringify(state)
    expect(serialized).not.toContain(promptCanary)
    expect(serialized).not.toContain(responseCanary)
    expect(serialized).not.toContain(keyCanary)
    expect(serialized).not.toContain('Learner One')
    expect(serialized).not.toContain('learner@example.com')
    expect(state.catalog.status).toBe('present')
    expect(state.watermark.status).toBe('present')
  })
})
