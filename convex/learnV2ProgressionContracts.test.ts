/// <reference types="vite/client" />
import { convexTest, type TestConvex } from 'convex-test'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { api, internal } from './_generated/api'
import { ConvexError, type GenericValidator } from 'convex/values'
import schema from './schema'
import { authorizeExport } from '../tests/fixtures/learn-v2-personal-export'
import { seedMeasurementStorage } from '../tests/fixtures/learn-v2-measurement-storage'
import { LEARN_V2_MASTERY_TRANSITION_VERSION } from '../shared/learn-v2-mastery'
import {
  LEARN_V2_MASTERY_TRANSITION_V2_VERSION,
  LEARN_V2_PRIOR_INSTRUCTION_PIN_VERSION,
  LEARN_V2_REMEDIAL_CAUSE_VERSION,
  deriveMasteryV2,
} from '../shared/learn-v2-mastery-v2'
import {
  LEARN_V2_PREREQUISITE_READINESS_VERSION,
  LEARN_V2_READINESS_SNAPSHOT_VERSION,
} from '../shared/learn-v2-prerequisites'
import {
  LEARN_PROGRESSION_COLLECTIONS,
  LEARN_PROGRESSION_STORAGE_LIMITS,
  LEARN_V2_REVISION_REPLACEMENT_VERSION,
} from '../shared/learn-v2-progression-storage-manifest'
import {
  masteryScopeKey,
  readScopedMasteryReadinessRecord,
  transitionScopedMasteryRecord,
} from './lib/learnV2MasteryScope'
import {
  assertRevisionReplacementAllowed,
  bumpVoidReplacementGuardRevision,
  isAnyPhaseDProgressionEnabled,
  isPhaseDProgressionEnabled,
  materializeEarnedObligation,
  readRevisionHandoffReceipt,
  readRevisionReplacementBlockers,
  recordReadinessAdmissionSnapshot,
  recordRevisionHandoffReceipt,
  registerEarnedObligation,
  registerProtectedWorkLink,
  resolvePhaseDAdmissionGate,
  resolvePhaseDCleanApplicationGate,
  resolvePhaseDHandoffGate,
  resolvePhaseDWorkloadGate,
  settleEarnedObligation,
  settleProtectedWorkLink,
} from './lib/learnV2RevisionReplacement'
import {
  LEARN_DELAYED_DELIVERY_VERSION,
  insertLearnSession,
  patchLearnSession,
  promoteLearnSession,
  readLearnSessionFromOriginal,
} from './lib/learnV2SessionStates'
import { HAS_APPROVED_LEARN_TEACHING_EPOCHS } from './lib/learnV2TeachingEpochFlag'
import { APPROVED_LEARN_TEACHING_EPOCHS, LEARN_TEACHING_ADMISSION_CONTROLS } from './lib/learnV2TeachingEpochRegistry'

const modules = import.meta.glob('./**/*.ts')
const OWNER = { tokenIdentifier: 'https://auth.example.com|d2-owner', name: 'D2 Owner' }
const FOREIGN = { tokenIdentifier: 'https://auth.example.com|d2-foreign', name: 'D2 Foreign' }
const DIGEST_A = `sha256:${'a'.repeat(64)}`
const DIGEST_B = `sha256:${'b'.repeat(64)}`
const EPOCH_PIN = {
  version: 'learn-v2.teaching-execution.v1' as const,
  kind: 'treatment' as const,
  epochId: 'd2-secret-epoch-canary',
  digest: `sha256:${'f'.repeat(64)}`,
}
const NOW = 1_800_000_000_000

afterEach(() => {
  vi.unstubAllEnvs()
})

async function seedVoidGraph(
  t: TestConvex<typeof schema>,
  userId: string,
  name: string,
  teachingExecutionRef?: typeof EPOCH_PIN,
) {
  return await t.run(async (ctx) => {
    const existingUser = await ctx.db.query('users')
      .withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId))
      .unique()
    const userIdRow = existingUser?._id ?? await ctx.db.insert('users', { tokenIdentifier: userId, name })
    const folderId = await ctx.db.insert('folders', { userId, name: `${name} Folder`, documentCount: 0 })
    const learningVoidId = await ctx.db.insert('learningVoids', {
      userId,
      folderId,
      title: `${name} Void`,
      status: 'active',
      revision: 1,
      ...(teachingExecutionRef ? { teachingExecutionRef } : {}),
      createdAt: NOW,
      updatedAt: NOW,
    })
    const blueprintId = await ctx.db.insert('learnBlueprints', {
      userId,
      learningVoidId,
      revision: 1,
      createdAt: NOW,
    })
    const blueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', {
      userId,
      blueprintId,
      learningVoidId,
      revision: 1,
      recordRevision: 1,
      status: 'active',
      ...(teachingExecutionRef ? { teachingExecutionRef } : {}),
      createdAt: NOW,
      updatedAt: NOW,
    })
    await ctx.db.patch(learningVoidId, { activeBlueprintRevisionId: blueprintRevisionId })
    const objectiveId = await ctx.db.insert('learnObjectives', {
      userId,
      blueprintRevisionId,
      order: 0,
      title: 'Core objective',
    })
    const studyPlanId = await ctx.db.insert('studyPlans', {
      userId,
      learningVoidId,
      revision: 1,
      ...(teachingExecutionRef ? { teachingExecutionRef } : {}),
      createdAt: NOW,
    })
    const studyPlanRevisionId = await ctx.db.insert('studyPlanRevisions', {
      userId,
      studyPlanId,
      learningVoidId,
      blueprintRevisionId,
      revision: 1,
      recordRevision: 1,
      status: 'active',
      ...(teachingExecutionRef ? { teachingExecutionRef } : {}),
      createdAt: NOW,
    })
    await ctx.db.patch(studyPlanId, { activeRevisionId: studyPlanRevisionId })
    const studySessionId = await ctx.db.insert('studySessions', {
      userId,
      studyPlanRevisionId,
      primaryObjectiveId: objectiveId,
      status: 'ready',
      revision: 1,
      scheduledStartAt: NOW,
      scheduledEndAt: NOW + 1_800_000,
      ...(teachingExecutionRef ? { teachingExecutionRef } : {}),
    })
    const sessionContentId = await ctx.db.insert('sessionContent', {
      userId,
      studySessionId,
      studyPlanRevisionId,
      blueprintRevisionId,
      objectiveId,
      revision: 1,
      status: 'published',
      ...(teachingExecutionRef ? { teachingExecutionRef } : {}),
      createdAt: NOW,
    })
    const sourceIdentityId = await ctx.db.insert('learnSourceIdentities', {
      userId,
      learningVoidId,
      origin: 'user_url',
      externalKey: `https://example.com/${name}`,
    })
    const sourceSnapshotId = await ctx.db.insert('learnSourceSnapshots', {
      userId,
      sourceIdentityId,
      learningVoidId,
      blueprintRevisionId,
      revision: 1,
      recordRevision: 1,
      status: 'user_accepted',
      effectiveStatus: 'user_accepted',
      createdAt: NOW,
    })
    return {
      userIdRow,
      folderId,
      learningVoidId,
      blueprintId,
      blueprintRevisionId,
      objectiveId,
      studyPlanId,
      studyPlanRevisionId,
      studySessionId,
      sessionContentId,
      sourceIdentityId,
      sourceSnapshotId,
    }
  })
}

function containsAnyValidator(validator: GenericValidator): boolean {
  if (validator.kind === 'any') return true
  if (validator.kind === 'object') {
    return Object.values(validator.fields).some(field => containsAnyValidator(field))
  }
  if (validator.kind === 'union') {
    return validator.members.some(member => containsAnyValidator(member))
  }
  if (validator.kind === 'array') {
    return containsAnyValidator(validator.element)
  }
  if (validator.kind === 'record') {
    return containsAnyValidator(validator.key) || containsAnyValidator(validator.value)
  }
  return false
}

describe('D2 Convex mastery scope, revision replacement guards, retention, deletion, and export', () => {
  test('schema forbids v.any() across all 6 new D2 progression tables and preserves default-off controls', async () => {
    for (const table of LEARN_PROGRESSION_COLLECTIONS) {
      const def = schema.tables[table]
      expect(def, table).toBeDefined()
      expect(containsAnyValidator(def.validator), `${table} must not use v.any()`).toBe(false)
    }

    expect(APPROVED_LEARN_TEACHING_EPOCHS).toEqual([])
    expect(HAS_APPROVED_LEARN_TEACHING_EPOCHS).toBe(false)
    expect(LEARN_TEACHING_ADMISSION_CONTROLS).toEqual({
      phaseDAdmission: false,
      phaseDCanvasAdmission: false,
      phaseEAdmission: false,
    })
    expect(isPhaseDProgressionEnabled('today')).toBe(false)
    expect(isPhaseDProgressionEnabled('canvas')).toBe(false)
    expect(isAnyPhaseDProgressionEnabled()).toBe(false)

    const t = convexTest(schema, modules)
    const graph = await seedVoidGraph(t, OWNER.tokenIdentifier, 'gate')
    expect(resolvePhaseDAdmissionGate('today')).toEqual({
      status: 'unavailable',
      predicateVersion: LEARN_V2_PREREQUISITE_READINESS_VERSION,
      reasonCode: 'phase_d_progression_disabled',
      canRetryGeneration: false,
    })
    expect(resolvePhaseDHandoffGate('today')).toEqual({
      status: 'unavailable',
      policyVersion: LEARN_V2_REVISION_REPLACEMENT_VERSION,
      reasonCode: 'phase_d_progression_disabled',
    })
    expect(resolvePhaseDWorkloadGate('today')).toEqual({
      status: 'unavailable',
      policyVersion: 'learn-v2.calibration-workload.v1',
      reasonCode: 'phase_d_progression_disabled',
    })
    expect(resolvePhaseDCleanApplicationGate(graph.studySessionId, 'canvas')).toEqual({
      status: 'unavailable',
      version: 'learn-v2.open-independent-application.v1',
      studySessionId: graph.studySessionId,
      code: 'phase_d_progression_disabled',
      reasonCodes: ['phase_d_progression_disabled'],
    })
  })

  test('master phaseDAdmission kill-switch closes all D2 Canvas gates and isAnyPhaseDProgressionEnabled even when phaseDCanvasAdmission is true', async () => {
    const t = convexTest(schema, modules)
    const graph = await seedVoidGraph(t, OWNER.tokenIdentifier, 'kill-switch')

    vi.resetModules()
    vi.doMock('./lib/learnV2TeachingEpochFlag', () => ({
      HAS_APPROVED_LEARN_TEACHING_EPOCHS: true,
    }))
    vi.doMock('./lib/learnV2TeachingEpochRegistry', () => ({
      APPROVED_LEARN_TEACHING_EPOCHS: [],
      LEARN_TEACHING_ADMISSION_CONTROLS: Object.freeze({
        phaseDAdmission: false,
        phaseDCanvasAdmission: true,
      }),
    }))
    try {
      const mod = await import('./lib/learnV2RevisionReplacement')
      expect(mod.isPhaseDProgressionEnabled('today')).toBe(false)
      expect(mod.isPhaseDProgressionEnabled('canvas')).toBe(false)
      expect(mod.isAnyPhaseDProgressionEnabled()).toBe(false)
      expect(mod.resolvePhaseDAdmissionGate('canvas')).toEqual({
        status: 'unavailable',
        predicateVersion: LEARN_V2_PREREQUISITE_READINESS_VERSION,
        reasonCode: 'phase_d_progression_disabled',
        canRetryGeneration: false,
      })
      expect(mod.resolvePhaseDHandoffGate('canvas')).toEqual({
        status: 'unavailable',
        policyVersion: LEARN_V2_REVISION_REPLACEMENT_VERSION,
        reasonCode: 'phase_d_progression_disabled',
      })
      expect(mod.resolvePhaseDWorkloadGate('canvas')).toEqual({
        status: 'unavailable',
        policyVersion: 'learn-v2.calibration-workload.v1',
        reasonCode: 'phase_d_progression_disabled',
      })
      expect(mod.resolvePhaseDCleanApplicationGate(graph.studySessionId, 'canvas')).toEqual({
        status: 'unavailable',
        version: 'learn-v2.open-independent-application.v1',
        studySessionId: graph.studySessionId,
        code: 'phase_d_progression_disabled',
        reasonCodes: ['phase_d_progression_disabled'],
      })
    }
    finally {
      vi.doUnmock('./lib/learnV2TeachingEpochFlag')
      vi.doUnmock('./lib/learnV2TeachingEpochRegistry')
      vi.resetModules()
    }
  })

  test('transitionScopedMasteryRecord supports v1 and v2, enforces readinessAttemptId invariants, and persists remedial/prior-instruction pins', async () => {
    const t = convexTest(schema, modules)
    const g = await seedVoidGraph(t, OWNER.tokenIdentifier, 'mastery')

    // 1. Calibration cannot establish readinessAttemptId.
    await t.run(async (ctx) => {
      const calAttemptId = await ctx.db.insert('masteryAttempts', {
        userId: OWNER.tokenIdentifier,
        blueprintRevisionId: g.blueprintRevisionId,
        objectiveId: g.objectiveId,
        kind: 'calibration',
        attemptedAt: NOW,
        idempotencyKey: 'cal-1',
        serverScorePercent: 90,
        usedHint: false,
        usedReveal: false,
        masteryStateBefore: 'unseen',
        masteryStateAfter: 'provisionally_known',
        masteryTransitionV2: {
          version: LEARN_V2_MASTERY_TRANSITION_V2_VERSION,
          event: 'calibration_pass',
          reason: 'calibration_provisional',
          readinessAttemptAction: 'clear',
          revokesReadiness: false,
        },
        masteryRecordRevision: 1,
      })
      // Caller mismatch against history.masteryTransitionV2.readinessAttemptAction is rejected.
      await expect(transitionScopedMasteryRecord(ctx, {
        userId: OWNER.tokenIdentifier,
        blueprintRevisionId: g.blueprintRevisionId,
        objectiveId: g.objectiveId,
        historyAttemptId: calAttemptId,
        readinessAttemptAction: 'establish',
        transition: { state: 'provisionally_known', lastAttemptId: calAttemptId, lastAttemptAt: NOW },
      })).rejects.toThrow(/does not match the authorizing v2 transition history/i)

      // Even if a forged calibration history requests 'establish', calibration cannot establish readinessAttemptId.
      const forgedCalId = await ctx.db.insert('masteryAttempts', {
        userId: OWNER.tokenIdentifier,
        blueprintRevisionId: g.blueprintRevisionId,
        objectiveId: g.objectiveId,
        kind: 'calibration',
        attemptedAt: NOW,
        idempotencyKey: 'cal-forged',
        serverScorePercent: 90,
        usedHint: false,
        usedReveal: false,
        masteryStateBefore: 'unseen',
        masteryStateAfter: 'independent',
        masteryTransitionV2: {
          version: LEARN_V2_MASTERY_TRANSITION_V2_VERSION,
          event: 'independent_pass',
          reason: 'unassisted_pass_independent',
          readinessAttemptAction: 'establish',
          revokesReadiness: false,
        },
        masteryRecordRevision: 1,
      })
      await expect(transitionScopedMasteryRecord(ctx, {
        userId: OWNER.tokenIdentifier,
        blueprintRevisionId: g.blueprintRevisionId,
        objectiveId: g.objectiveId,
        historyAttemptId: forgedCalId,
        transition: { state: 'independent', lastAttemptId: forgedCalId, lastAttemptAt: NOW },
      })).rejects.toThrow(/qualifying application or retained transfer/i)

      // An attempt with omitted usedHint / usedReveal cannot establish readinessAttemptId (must be explicitly false).
      const unknownAssistId = await ctx.db.insert('masteryAttempts', {
        userId: OWNER.tokenIdentifier,
        blueprintRevisionId: g.blueprintRevisionId,
        objectiveId: g.objectiveId,
        kind: 'independent_application',
        attemptedAt: NOW,
        idempotencyKey: 'unknown-assist-1',
        serverScorePercent: 90,
        masteryStateBefore: 'unseen',
        masteryStateAfter: 'independent',
        masteryTransitionV2: {
          version: LEARN_V2_MASTERY_TRANSITION_V2_VERSION,
          event: 'independent_pass',
          reason: 'unassisted_pass_independent',
          readinessAttemptAction: 'establish',
          revokesReadiness: false,
        },
        masteryRecordRevision: 1,
      })
      await expect(transitionScopedMasteryRecord(ctx, {
        userId: OWNER.tokenIdentifier,
        blueprintRevisionId: g.blueprintRevisionId,
        objectiveId: g.objectiveId,
        historyAttemptId: unknownAssistId,
        transition: { state: 'independent', lastAttemptId: unknownAssistId, lastAttemptAt: NOW },
      })).rejects.toThrow(/qualifying application or retained transfer/i)

      // Omitting input.readinessAttemptAction defaults to history.masteryTransitionV2.readinessAttemptAction.
      await transitionScopedMasteryRecord(ctx, {
        userId: OWNER.tokenIdentifier,
        blueprintRevisionId: g.blueprintRevisionId,
        objectiveId: g.objectiveId,
        historyAttemptId: calAttemptId,
        transition: { state: 'provisionally_known', lastAttemptId: calAttemptId, lastAttemptAt: NOW },
      })
    })

    // 2. Qualifying unassisted pass establishes readinessAttemptId; later assisted pass preserves it.
    const passId = await t.run(async (ctx) => {
      const id = await ctx.db.insert('masteryAttempts', {
        userId: OWNER.tokenIdentifier,
        blueprintRevisionId: g.blueprintRevisionId,
        objectiveId: g.objectiveId,
        kind: 'independent_application',
        attemptedAt: NOW + 1_000,
        idempotencyKey: 'ind-1',
        serverScorePercent: 85,
        usedHint: false,
        usedReveal: false,
        masteryStateBefore: 'provisionally_known',
        masteryStateAfter: 'independent',
        masteryTransitionV2: {
          version: LEARN_V2_MASTERY_TRANSITION_V2_VERSION,
          event: 'independent_pass',
          reason: 'unassisted_pass_independent',
          readinessAttemptAction: 'establish',
          revokesReadiness: false,
        },
        masteryRecordRevision: 2,
      })
      await transitionScopedMasteryRecord(ctx, {
        userId: OWNER.tokenIdentifier,
        blueprintRevisionId: g.blueprintRevisionId,
        objectiveId: g.objectiveId,
        historyAttemptId: id,
        transition: {
          state: 'independent',
          lastAttemptId: id,
          lastAttemptAt: NOW + 1_000,
          firstIndependentPassAt: NOW + 1_000,
          firstIndependentLocalDate: '2026-11-06',
          firstIndependentTimezone: 'America/Toronto',
        },
      })
      return id
    })

    await t.run(async (ctx) => {
      const assistedId = await ctx.db.insert('masteryAttempts', {
        userId: OWNER.tokenIdentifier,
        blueprintRevisionId: g.blueprintRevisionId,
        objectiveId: g.objectiveId,
        kind: 'independent_application',
        attemptedAt: NOW + 2_000,
        idempotencyKey: 'assisted-1',
        serverScorePercent: 95,
        usedHint: true,
        usedReveal: false,
        masteryStateBefore: 'independent',
        masteryStateAfter: 'independent',
        masteryTransitionV2: {
          version: LEARN_V2_MASTERY_TRANSITION_V2_VERSION,
          event: 'assisted_pass',
          reason: 'assisted_mastery_preserved',
          readinessAttemptAction: 'preserve',
          revokesReadiness: false,
        },
        masteryRecordRevision: 3,
      })

      // Clearing readinessAttemptId explicitly while remaining in independent/retained is rejected.
      await expect(transitionScopedMasteryRecord(ctx, {
        userId: OWNER.tokenIdentifier,
        blueprintRevisionId: g.blueprintRevisionId,
        objectiveId: g.objectiveId,
        historyAttemptId: assistedId,
        readinessAttemptAction: 'preserve',
        transition: { state: 'independent', lastAttemptId: assistedId, lastAttemptAt: NOW + 2_000, readinessAttemptId: undefined },
      })).rejects.toThrow(/cannot clear readinessAttemptId/i)

      const forgedClearId = await ctx.db.insert('masteryAttempts', {
        userId: OWNER.tokenIdentifier,
        blueprintRevisionId: g.blueprintRevisionId,
        objectiveId: g.objectiveId,
        kind: 'independent_application',
        attemptedAt: NOW + 2_000,
        idempotencyKey: 'assisted-clear-forged',
        serverScorePercent: 95,
        usedHint: true,
        usedReveal: false,
        masteryStateBefore: 'independent',
        masteryStateAfter: 'independent',
        masteryTransitionV2: {
          version: LEARN_V2_MASTERY_TRANSITION_V2_VERSION,
          event: 'assisted_pass',
          reason: 'assisted_mastery_preserved',
          readinessAttemptAction: 'clear',
          revokesReadiness: false,
        },
        masteryRecordRevision: 3,
      })
      await expect(transitionScopedMasteryRecord(ctx, {
        userId: OWNER.tokenIdentifier,
        blueprintRevisionId: g.blueprintRevisionId,
        objectiveId: g.objectiveId,
        historyAttemptId: forgedClearId,
        readinessAttemptAction: 'clear',
        transition: { state: 'independent', lastAttemptId: forgedClearId, lastAttemptAt: NOW + 2_000 },
      })).rejects.toThrow(/cannot clear readinessAttemptId/i)

      await transitionScopedMasteryRecord(ctx, {
        userId: OWNER.tokenIdentifier,
        blueprintRevisionId: g.blueprintRevisionId,
        objectiveId: g.objectiveId,
        historyAttemptId: assistedId,
        readinessAttemptAction: 'preserve',
        transition: { state: 'independent', lastAttemptId: assistedId, lastAttemptAt: NOW + 2_000 },
      })
      const readiness = await readScopedMasteryReadinessRecord(ctx, OWNER.tokenIdentifier, g.blueprintRevisionId, g.objectiveId)
      expect(readiness.proofSource).toBe('readiness_pointer')
      expect(readiness.proofAttempt?._id).toBe(passId)
      expect(readiness.record?.lastAttemptId).toBe(assistedId)
    })

    // 3. Valid unassisted failure clears readinessAttemptId and stores remedialCause + priorInstructionPin.
    await t.run(async (ctx) => {
      const derived = deriveMasteryV2({
        scorePercent: 60,
        assisted: false,
        kind: 'independent_application',
        previousState: 'independent',
        firstIndependentLocalDate: '2026-11-06',
      })
      const failId = await ctx.db.insert('masteryAttempts', {
        userId: OWNER.tokenIdentifier,
        blueprintRevisionId: g.blueprintRevisionId,
        objectiveId: g.objectiveId,
        kind: 'independent_application',
        attemptedAt: NOW + 3_000,
        idempotencyKey: 'fail-1',
        serverScorePercent: 60,
        usedHint: false,
        usedReveal: false,
        masteryStateBefore: 'independent',
        masteryStateAfter: derived.state,
        masteryTransitionV2: {
          version: derived.transitionVersion,
          event: derived.event,
          reason: derived.reason,
          readinessAttemptAction: derived.readinessAttemptAction,
          revokesReadiness: derived.revokesReadiness,
        },
        masteryRecordRevision: 4,
      })
      await transitionScopedMasteryRecord(ctx, {
        userId: OWNER.tokenIdentifier,
        blueprintRevisionId: g.blueprintRevisionId,
        objectiveId: g.objectiveId,
        historyAttemptId: failId,
        readinessAttemptAction: derived.readinessAttemptAction,
        transition: {
          state: derived.state,
          lastAttemptId: failId,
          lastAttemptAt: NOW + 3_000,
          remediationAttemptId: failId,
          remedialCause: {
            version: LEARN_V2_REMEDIAL_CAUSE_VERSION,
            kind: 'unassisted_application_failure',
            attemptId: failId,
            scorePercent: 60,
            assisted: false,
            failedCriterionKeys: ['apply-model'],
            misconceptionTags: ['confused_concepts'],
            recordedAt: NOW + 3_000,
          },
          priorInstructionPin: {
            version: LEARN_V2_PRIOR_INSTRUCTION_PIN_VERSION,
            studySessionId: g.studySessionId,
            sessionContentId: g.sessionContentId,
            contentRevision: 1,
            blueprintRevisionId: g.blueprintRevisionId,
            objectiveId: g.objectiveId,
            teachingCaseRefs: ['case-a'],
            applicationCaseRef: 'case-b',
            pinnedAt: NOW + 3_000,
          },
        },
      })
      const afterFail = await readScopedMasteryReadinessRecord(ctx, OWNER.tokenIdentifier, g.blueprintRevisionId, g.objectiveId)
      expect(afterFail.record?.state).toBe('needs_review')
      expect(afterFail.record?.readinessAttemptId).toBeUndefined()
      expect(afterFail.record?.remedialCause?.kind).toBe('unassisted_application_failure')
      expect(afterFail.record?.priorInstructionPin?.sessionContentId).toBe(g.sessionContentId)

      // Mixed v1 + v2 history attempt is rejected.
      const mixedId = await ctx.db.insert('masteryAttempts', {
        userId: OWNER.tokenIdentifier,
        blueprintRevisionId: g.blueprintRevisionId,
        objectiveId: g.objectiveId,
        kind: 'independent_application',
        attemptedAt: NOW + 4_000,
        idempotencyKey: 'mixed-1',
        serverScorePercent: 90,
        masteryStateBefore: 'needs_review',
        masteryStateAfter: 'independent',
        masteryTransitionVersion: LEARN_V2_MASTERY_TRANSITION_VERSION,
        masteryTransitionV2: {
          version: LEARN_V2_MASTERY_TRANSITION_V2_VERSION,
          event: 'independent_pass',
          reason: 'unassisted_pass_independent',
          readinessAttemptAction: 'establish',
          revokesReadiness: false,
        },
        masteryRecordRevision: 5,
      })
      await expect(transitionScopedMasteryRecord(ctx, {
        userId: OWNER.tokenIdentifier,
        blueprintRevisionId: g.blueprintRevisionId,
        objectiveId: g.objectiveId,
        historyAttemptId: mixedId,
        transition: { state: 'independent' },
      })).rejects.toThrow(/does not authorize/i)
    })

    // 4. Legacy v1 independent record without readinessAttemptId backfills from qualifying lastAttemptId on v2 preserve,
    //    and clear on independent/retained throws unconditionally even when record.readinessAttemptId is undefined.
    await t.run(async (ctx) => {
      const legacyObjId = await ctx.db.insert('learnObjectives', {
        userId: OWNER.tokenIdentifier,
        blueprintRevisionId: g.blueprintRevisionId,
        order: 1,
        title: 'Legacy objective',
      })
      const legacyPassId = await ctx.db.insert('masteryAttempts', {
        userId: OWNER.tokenIdentifier,
        blueprintRevisionId: g.blueprintRevisionId,
        objectiveId: legacyObjId,
        kind: 'independent_application',
        attemptedAt: NOW + 5_000,
        idempotencyKey: 'legacy-v1-pass',
        serverScorePercent: 88,
        usedHint: false,
        usedReveal: false,
        masteryStateBefore: 'unseen',
        masteryStateAfter: 'independent',
        masteryTransitionVersion: LEARN_V2_MASTERY_TRANSITION_VERSION,
        masteryRecordRevision: 1,
      })
      const legacyScopeKey = await masteryScopeKey(OWNER.tokenIdentifier, g.blueprintRevisionId, legacyObjId)
      await ctx.db.insert('masteryRecords', {
        userId: OWNER.tokenIdentifier,
        blueprintRevisionId: g.blueprintRevisionId,
        objectiveId: legacyObjId,
        scopeKey: legacyScopeKey,
        state: 'independent',
        recordRevision: 1,
        lastAttemptId: legacyPassId,
        lastAttemptAt: NOW + 5_000,
        firstIndependentPassAt: NOW + 5_000,
        firstIndependentLocalDate: '2026-11-06',
        firstIndependentTimezone: 'America/Toronto',
        updatedAt: NOW + 5_000,
      })

      // Unconditional clear guard rejects clear on qualifying state even while readinessAttemptId is undefined.
      const clearOnLegacyId = await ctx.db.insert('masteryAttempts', {
        userId: OWNER.tokenIdentifier,
        blueprintRevisionId: g.blueprintRevisionId,
        objectiveId: legacyObjId,
        kind: 'independent_application',
        attemptedAt: NOW + 5_500,
        idempotencyKey: 'legacy-v1-forged-clear',
        serverScorePercent: 50,
        usedHint: true,
        usedReveal: false,
        masteryStateBefore: 'independent',
        masteryStateAfter: 'independent',
        masteryTransitionV2: {
          version: LEARN_V2_MASTERY_TRANSITION_V2_VERSION,
          event: 'assisted_application_fail',
          reason: 'assisted_mastery_preserved',
          readinessAttemptAction: 'clear',
          revokesReadiness: false,
        },
        masteryRecordRevision: 2,
      })
      await expect(transitionScopedMasteryRecord(ctx, {
        userId: OWNER.tokenIdentifier,
        blueprintRevisionId: g.blueprintRevisionId,
        objectiveId: legacyObjId,
        historyAttemptId: clearOnLegacyId,
        readinessAttemptAction: 'clear',
        transition: { state: 'independent', lastAttemptId: clearOnLegacyId, lastAttemptAt: NOW + 5_500 },
      })).rejects.toThrow(/cannot clear readinessAttemptId while remaining in a qualifying mastery state/i)

      // V2 assisted_application_fail (preserve) backfills readinessAttemptId from legacy qualifying lastAttemptId.
      const assistedFailId = await ctx.db.insert('masteryAttempts', {
        userId: OWNER.tokenIdentifier,
        blueprintRevisionId: g.blueprintRevisionId,
        objectiveId: legacyObjId,
        kind: 'independent_application',
        attemptedAt: NOW + 6_000,
        idempotencyKey: 'legacy-v2-assisted-fail',
        serverScorePercent: 50,
        usedHint: true,
        usedReveal: false,
        masteryStateBefore: 'independent',
        masteryStateAfter: 'independent',
        masteryTransitionV2: {
          version: LEARN_V2_MASTERY_TRANSITION_V2_VERSION,
          event: 'assisted_application_fail',
          reason: 'assisted_mastery_preserved',
          readinessAttemptAction: 'preserve',
          revokesReadiness: false,
        },
        masteryRecordRevision: 2,
      })
      await expect(transitionScopedMasteryRecord(ctx, {
        userId: OWNER.tokenIdentifier,
        blueprintRevisionId: g.blueprintRevisionId,
        objectiveId: legacyObjId,
        historyAttemptId: assistedFailId,
        readinessAttemptAction: 'preserve',
        transition: { state: 'independent', lastAttemptId: assistedFailId, lastAttemptAt: NOW + 6_000, readinessAttemptId: undefined },
      })).rejects.toThrow(/cannot clear readinessAttemptId while preserving/i)

      await transitionScopedMasteryRecord(ctx, {
        userId: OWNER.tokenIdentifier,
        blueprintRevisionId: g.blueprintRevisionId,
        objectiveId: legacyObjId,
        historyAttemptId: assistedFailId,
        transition: { state: 'independent', lastAttemptId: assistedFailId, lastAttemptAt: NOW + 6_000 },
      })
      const backfilled = await readScopedMasteryReadinessRecord(ctx, OWNER.tokenIdentifier, g.blueprintRevisionId, legacyObjId)
      expect(backfilled.proofSource).toBe('readiness_pointer')
      expect(backfilled.record?.readinessAttemptId).toBe(legacyPassId)
      expect(backfilled.proofAttempt?._id).toBe(legacyPassId)
      expect(backfilled.record?.lastAttemptId).toBe(assistedFailId)
    })
  })

  test('revision replacement guard enforces indexed protected-work, earned obligations, overflow fail-closed, cross-Void lineage checks, and idempotent handoff receipts', async () => {
    const t = convexTest(schema, modules)
    const g = await seedVoidGraph(t, OWNER.tokenIdentifier, 'guard')
    const other = await seedVoidGraph(t, OWNER.tokenIdentifier, 'guard-other-void')

    await t.run(async (ctx) => {
      // Untracked Void fails closed in readRevisionReplacementBlockers and throws ConvexError from assertRevisionReplacementAllowed.
      const untracked = await readRevisionReplacementBlockers(ctx, {
        userId: OWNER.tokenIdentifier,
        learningVoidId: g.learningVoidId,
        replacementKind: 'plan_reflow',
      })
      expect(untracked).toMatchObject({
        status: 'blocked',
        code: 'revision_replacement_deferred',
        reasonCodes: ['unverified_guard_tracking'],
      })
      let thrownUntracked: unknown
      try {
        await assertRevisionReplacementAllowed(ctx, {
          userId: OWNER.tokenIdentifier,
          learningVoidId: g.learningVoidId,
          replacementKind: 'plan_reflow',
        })
      }
      catch (err) {
        thrownUntracked = err
      }
      expect(thrownUntracked).toBeInstanceOf(ConvexError)
      if (!(thrownUntracked instanceof ConvexError)) {
        throw new Error('Expected ConvexError')
      }
      expect(thrownUntracked.data).toEqual(untracked)

      // Non-initialized guard bump defaults to legacy_unverified rather than silently promoting to indexed_v1.
      const uninitializedBump = await bumpVoidReplacementGuardRevision(ctx, {
        userId: OWNER.tokenIdentifier,
        learningVoidId: g.learningVoidId,
        eventKind: 'protected_work_registered',
        now: NOW - 100,
      })
      expect(uninitializedBump.trackingMode).toBe('legacy_unverified')
      expect(await readRevisionReplacementBlockers(ctx, {
        userId: OWNER.tokenIdentifier,
        learningVoidId: g.learningVoidId,
        replacementKind: 'plan_reflow',
      })).toMatchObject({
        status: 'blocked',
        reasonCodes: ['unverified_guard_tracking'],
      })

      // Initialize guard explicitly as indexed_v1 -> allowed.
      const init = await bumpVoidReplacementGuardRevision(ctx, {
        userId: OWNER.tokenIdentifier,
        learningVoidId: g.learningVoidId,
        eventKind: 'initialized',
        trackingMode: 'indexed_v1',
        now: NOW,
      })
      expect(init.trackingMode).toBe('indexed_v1')
      expect(init.guardRevision).toBe(2)

      // Counter/guard divergence fails closed (no cached-counter-only quiescence claim).
      await ctx.db.patch(g.learningVoidId, { replacementGuardRevision: 999 })
      expect(await readRevisionReplacementBlockers(ctx, {
        userId: OWNER.tokenIdentifier,
        learningVoidId: g.learningVoidId,
        replacementKind: 'plan_reflow',
      })).toMatchObject({
        status: 'blocked',
        reasonCodes: ['guard_revision_mismatch'],
      })
      await ctx.db.patch(g.learningVoidId, { replacementGuardRevision: init.guardRevision })

      // Cross-Void optional foreign keys and mismatched teachingEpochPin are rejected on registration & materialization.
      await expect(registerProtectedWorkLink(ctx, {
        userId: OWNER.tokenIdentifier,
        learningVoidId: g.learningVoidId,
        blueprintRevisionId: g.blueprintRevisionId,
        studySessionId: other.studySessionId,
        workKind: 'admitted_session',
        now: NOW + 50,
      })).rejects.toThrow(/does not belong to the owned Learning Void/i)

      await expect(registerEarnedObligation(ctx, {
        userId: OWNER.tokenIdentifier,
        learningVoidId: g.learningVoidId,
        blueprintRevisionId: g.blueprintRevisionId,
        objectiveId: g.objectiveId,
        studyPlanId: other.studyPlanId,
        obligationKind: 'retained_check',
        now: NOW + 50,
      })).rejects.toThrow(/does not belong to the owned Learning Void/i)

      const mismatchedEpoch = {
        ...EPOCH_PIN,
        epochId: 'different-epoch-id',
      }

      // Symmetric baseline/treatment epoch isolation: treatment teachingEpochPin is rejected on unstamped baseline parents.
      await expect(registerProtectedWorkLink(ctx, {
        userId: OWNER.tokenIdentifier,
        learningVoidId: g.learningVoidId,
        blueprintRevisionId: g.blueprintRevisionId,
        workKind: 'admitted_session',
        teachingEpochPin: EPOCH_PIN,
        now: NOW + 45,
      })).rejects.toThrow(/requires symmetric teachingEpochPin and parent teachingExecutionRef/i)

      await expect(registerEarnedObligation(ctx, {
        userId: OWNER.tokenIdentifier,
        learningVoidId: g.learningVoidId,
        blueprintRevisionId: g.blueprintRevisionId,
        objectiveId: g.objectiveId,
        obligationKind: 'retained_check',
        teachingEpochPin: EPOCH_PIN,
        now: NOW + 45,
      })).rejects.toThrow(/requires symmetric teachingEpochPin and parent teachingExecutionRef/i)

      // Partial treatment stamping (Void stamped while blueprintRevision is still unstamped baseline) also fails closed.
      await ctx.db.patch(g.learningVoidId, { teachingExecutionRef: EPOCH_PIN })
      await expect(registerProtectedWorkLink(ctx, {
        userId: OWNER.tokenIdentifier,
        learningVoidId: g.learningVoidId,
        blueprintRevisionId: g.blueprintRevisionId,
        workKind: 'admitted_session',
        teachingEpochPin: EPOCH_PIN,
        now: NOW + 46,
      })).rejects.toThrow(/blueprint revision requires symmetric teachingEpochPin and parent teachingExecutionRef/i)

      // Stamp the full treatment graph symmetrically before verifying mismatch & unpinned rejections.
      await ctx.db.patch(g.blueprintRevisionId, { teachingExecutionRef: EPOCH_PIN })
      await ctx.db.patch(g.studyPlanId, { teachingExecutionRef: EPOCH_PIN })
      await ctx.db.patch(g.studyPlanRevisionId, { teachingExecutionRef: EPOCH_PIN })
      await ctx.db.patch(g.studySessionId, { teachingExecutionRef: EPOCH_PIN })
      await ctx.db.patch(g.sessionContentId, { teachingExecutionRef: EPOCH_PIN })

      await expect(registerProtectedWorkLink(ctx, {
        userId: OWNER.tokenIdentifier,
        learningVoidId: g.learningVoidId,
        blueprintRevisionId: g.blueprintRevisionId,
        workKind: 'admitted_session',
        teachingEpochPin: mismatchedEpoch,
        now: NOW + 50,
      })).rejects.toThrow(/teachingEpochPin does not match parent/i)

      // Unpinned write under a treatment-stamped parent is rejected (cannot strip epoch isolation).
      await expect(registerProtectedWorkLink(ctx, {
        userId: OWNER.tokenIdentifier,
        learningVoidId: g.learningVoidId,
        blueprintRevisionId: g.blueprintRevisionId,
        workKind: 'admitted_session',
        now: NOW + 50,
      })).rejects.toThrow(/requires symmetric teachingEpochPin and parent teachingExecutionRef/i)

      // A study session stamped with a mismatched teachingExecutionRef is rejected across protected-work and snapshot writes.
      await ctx.db.patch(g.studySessionId, { teachingExecutionRef: mismatchedEpoch })
      await expect(registerProtectedWorkLink(ctx, {
        userId: OWNER.tokenIdentifier,
        learningVoidId: g.learningVoidId,
        blueprintRevisionId: g.blueprintRevisionId,
        studySessionId: g.studySessionId,
        workKind: 'admitted_session',
        teachingEpochPin: EPOCH_PIN,
        now: NOW + 55,
      })).rejects.toThrow(/study session teachingEpochPin does not match parent/i)
      await expect(registerEarnedObligation(ctx, {
        userId: OWNER.tokenIdentifier,
        learningVoidId: g.learningVoidId,
        blueprintRevisionId: g.blueprintRevisionId,
        objectiveId: g.objectiveId,
        studySessionId: g.studySessionId,
        obligationKind: 'retained_check',
        teachingEpochPin: EPOCH_PIN,
        now: NOW + 55,
      })).rejects.toThrow(/study session teachingEpochPin does not match parent/i)
      await ctx.db.patch(g.studySessionId, { teachingExecutionRef: EPOCH_PIN })

      // Active protected work blocks BOTH plan_reflow and blueprint_replacement.
      const work = await registerProtectedWorkLink(ctx, {
        userId: OWNER.tokenIdentifier,
        learningVoidId: g.learningVoidId,
        blueprintRevisionId: g.blueprintRevisionId,
        studyPlanId: g.studyPlanId,
        studyPlanRevisionId: g.studyPlanRevisionId,
        workKind: 'admitted_session',
        studySessionId: g.studySessionId,
        teachingEpochPin: EPOCH_PIN,
        now: NOW + 100,
      })
      const blockedReflow = await readRevisionReplacementBlockers(ctx, {
        userId: OWNER.tokenIdentifier,
        learningVoidId: g.learningVoidId,
        replacementKind: 'plan_reflow',
      })
      expect(blockedReflow).toMatchObject({
        status: 'blocked',
        code: 'revision_replacement_deferred',
        reasonCodes: ['active_admitted_session'],
      })
      expect(blockedReflow.blockingReferences).toHaveLength(1)
      await expect(assertRevisionReplacementAllowed(ctx, {
        userId: OWNER.tokenIdentifier,
        learningVoidId: g.learningVoidId,
        replacementKind: 'plan_reflow',
      })).rejects.toBeInstanceOf(ConvexError)

      // Settling protected work clears reflow blocker.
      await settleProtectedWorkLink(ctx, {
        userId: OWNER.tokenIdentifier,
        linkId: work.linkId,
        terminalDisposition: 'scored_pass',
        now: NOW + 200,
      })

      // Unmaterialized earned obligation blocks blueprint_replacement, while allowing same-blueprint plan_reflow.
      const obligation = await registerEarnedObligation(ctx, {
        userId: OWNER.tokenIdentifier,
        learningVoidId: g.learningVoidId,
        blueprintRevisionId: g.blueprintRevisionId,
        objectiveId: g.objectiveId,
        obligationKind: 'retained_check',
        status: 'earned_unmaterialized',
        firstIndependentLocalDate: '2026-11-06',
        timezone: 'America/Toronto',
        horizonDays: 7,
        teachingEpochPin: EPOCH_PIN,
        now: NOW + 300,
      })
      expect((await assertRevisionReplacementAllowed(ctx, {
        userId: OWNER.tokenIdentifier,
        learningVoidId: g.learningVoidId,
        replacementKind: 'plan_reflow',
      })).status).toBe('allowed')

      // Passing a mismatched activeBlueprintRevisionId fails closed with blueprint_revision_mismatch.
      expect(await readRevisionReplacementBlockers(ctx, {
        userId: OWNER.tokenIdentifier,
        learningVoidId: g.learningVoidId,
        replacementKind: 'blueprint_replacement',
        activeBlueprintRevisionId: other.blueprintRevisionId,
      })).toMatchObject({
        status: 'blocked',
        code: 'revision_replacement_deferred',
        reasonCodes: expect.arrayContaining(['blueprint_revision_mismatch']),
      })

      const blockedSwap = await readRevisionReplacementBlockers(ctx, {
        userId: OWNER.tokenIdentifier,
        learningVoidId: g.learningVoidId,
        replacementKind: 'blueprint_replacement',
        activeBlueprintRevisionId: g.blueprintRevisionId,
      })
      expect(blockedSwap).toMatchObject({
        status: 'blocked',
        code: 'revision_replacement_deferred',
        reasonCodes: ['unmaterialized_retained_check'],
      })

      // Materializing with a cross-Void session is rejected; matching session succeeds and still blocks blueprint_replacement until settled.
      await expect(materializeEarnedObligation(ctx, {
        userId: OWNER.tokenIdentifier,
        obligationId: obligation.obligationId,
        studySessionId: other.studySessionId,
        now: NOW + 350,
      })).rejects.toThrow(/does not belong to the owned Learning Void/i)

      await ctx.db.patch(g.studySessionId, { teachingExecutionRef: mismatchedEpoch })
      await expect(materializeEarnedObligation(ctx, {
        userId: OWNER.tokenIdentifier,
        obligationId: obligation.obligationId,
        studySessionId: g.studySessionId,
        now: NOW + 360,
      })).rejects.toThrow(/study session teachingEpochPin does not match parent/i)
      await ctx.db.patch(g.studySessionId, { teachingExecutionRef: EPOCH_PIN })

      await materializeEarnedObligation(ctx, {
        userId: OWNER.tokenIdentifier,
        obligationId: obligation.obligationId,
        studySessionId: g.studySessionId,
        now: NOW + 400,
      })
      expect(await readRevisionReplacementBlockers(ctx, {
        userId: OWNER.tokenIdentifier,
        learningVoidId: g.learningVoidId,
        replacementKind: 'blueprint_replacement',
        activeBlueprintRevisionId: g.blueprintRevisionId,
      })).toMatchObject({
        status: 'blocked',
        reasonCodes: ['outstanding_retained_check'],
      })

      const settled = await settleEarnedObligation(ctx, {
        userId: OWNER.tokenIdentifier,
        obligationId: obligation.obligationId,
        terminalDisposition: 'scored_pass',
        now: NOW + 500,
      })
      const allowedSwap = await assertRevisionReplacementAllowed(ctx, {
        userId: OWNER.tokenIdentifier,
        learningVoidId: g.learningVoidId,
        replacementKind: 'blueprint_replacement',
        activeBlueprintRevisionId: g.blueprintRevisionId,
        expectedGuardRevision: settled.guardRevision,
      })
      expect(allowedSwap.status).toBe('allowed')

      // Stale expectedGuardRevision returns a typed conflict without inserting a receipt or bumping the guard.
      const staleReceipt = await recordRevisionHandoffReceipt(ctx, {
        userId: OWNER.tokenIdentifier,
        learningVoidId: g.learningVoidId,
        command: 'blueprint_replacement',
        idempotencyKeyHash: `sha256:${'9'.repeat(64)}`,
        requestDigest: DIGEST_A,
        expectedGuardRevision: settled.guardRevision - 1,
        previousBlueprintRevisionId: g.blueprintRevisionId,
        teachingEpochPin: EPOCH_PIN,
        now: NOW + 550,
      })
      expect(staleReceipt).toEqual({
        status: 'conflict',
        code: 'stale_guard_revision',
        currentGuardRevision: settled.guardRevision,
      })

      // Cross-Void blueprint/plan revision references are rejected on handoff receipts.
      await expect(recordRevisionHandoffReceipt(ctx, {
        userId: OWNER.tokenIdentifier,
        learningVoidId: g.learningVoidId,
        command: 'blueprint_replacement',
        idempotencyKeyHash: `sha256:${'8'.repeat(64)}`,
        requestDigest: DIGEST_A,
        expectedGuardRevision: settled.guardRevision,
        previousBlueprintRevisionId: other.blueprintRevisionId,
        teachingEpochPin: EPOCH_PIN,
        now: NOW + 560,
      })).rejects.toThrow(/does not belong to the owned Learning Void/i)

      // Readiness admission snapshots validate session/ancestor lineage and reject available status on purged/unaccepted sources.
      await expect(recordReadinessAdmissionSnapshot(ctx, {
        userId: OWNER.tokenIdentifier,
        snapshot: {
          version: LEARN_V2_READINESS_SNAPSHOT_VERSION,
          predicateVersion: LEARN_V2_PREREQUISITE_READINESS_VERSION,
          learningVoidId: g.learningVoidId,
          blueprintRevisionId: g.blueprintRevisionId,
          blueprintRecordRevision: 1,
          studyPlanRevisionId: other.studyPlanRevisionId,
          studySessionId: g.studySessionId,
          primaryObjectiveId: g.objectiveId,
          sessionContentId: g.sessionContentId,
          contentRevision: 1,
          graphDigest: DIGEST_B,
          observedAncestors: [],
          sourceSnapshotIds: [g.sourceSnapshotId],
          evidenceStatus: 'available',
          admittedAt: NOW + 570,
        },
        teachingEpochPin: EPOCH_PIN,
        now: NOW + 570,
      })).rejects.toThrow(/does not belong to the owned Learning Void/i)

      await ctx.db.patch(g.sourceSnapshotId, { evidencePurgedAt: NOW + 575 })
      await expect(recordReadinessAdmissionSnapshot(ctx, {
        userId: OWNER.tokenIdentifier,
        snapshot: {
          version: LEARN_V2_READINESS_SNAPSHOT_VERSION,
          predicateVersion: LEARN_V2_PREREQUISITE_READINESS_VERSION,
          learningVoidId: g.learningVoidId,
          blueprintRevisionId: g.blueprintRevisionId,
          blueprintRecordRevision: 1,
          studyPlanRevisionId: g.studyPlanRevisionId,
          studySessionId: g.studySessionId,
          primaryObjectiveId: g.objectiveId,
          sessionContentId: g.sessionContentId,
          contentRevision: 1,
          graphDigest: DIGEST_B,
          observedAncestors: [],
          sourceSnapshotIds: [g.sourceSnapshotId],
          evidenceStatus: 'available',
          admittedAt: NOW + 576,
        },
        teachingEpochPin: EPOCH_PIN,
        now: NOW + 576,
      })).rejects.toThrow(/purged, tombstoned, unaccepted, prohibited, or conflicted source evidence/i)
      await ctx.db.patch(g.sourceSnapshotId, { evidencePurgedAt: undefined })

      // Rights-prohibited, conflict-unresolved, non-user_accepted status, and tombstoned identity cannot be admitted as available.
      await ctx.db.patch(g.sourceSnapshotId, { rightsStatus: 'prohibited' })
      await expect(recordReadinessAdmissionSnapshot(ctx, {
        userId: OWNER.tokenIdentifier,
        snapshot: {
          version: LEARN_V2_READINESS_SNAPSHOT_VERSION,
          predicateVersion: LEARN_V2_PREREQUISITE_READINESS_VERSION,
          learningVoidId: g.learningVoidId,
          blueprintRevisionId: g.blueprintRevisionId,
          blueprintRecordRevision: 1,
          studyPlanRevisionId: g.studyPlanRevisionId,
          studySessionId: g.studySessionId,
          primaryObjectiveId: g.objectiveId,
          sessionContentId: g.sessionContentId,
          contentRevision: 1,
          graphDigest: DIGEST_B,
          observedAncestors: [],
          sourceSnapshotIds: [g.sourceSnapshotId],
          evidenceStatus: 'available',
          admittedAt: NOW + 576,
        },
        teachingEpochPin: EPOCH_PIN,
        now: NOW + 576,
      })).rejects.toThrow(/purged, tombstoned, unaccepted, prohibited, or conflicted source evidence/i)
      await ctx.db.patch(g.sourceSnapshotId, { rightsStatus: 'permitted', conflictStatus: 'unresolved' })
      await expect(recordReadinessAdmissionSnapshot(ctx, {
        userId: OWNER.tokenIdentifier,
        snapshot: {
          version: LEARN_V2_READINESS_SNAPSHOT_VERSION,
          predicateVersion: LEARN_V2_PREREQUISITE_READINESS_VERSION,
          learningVoidId: g.learningVoidId,
          blueprintRevisionId: g.blueprintRevisionId,
          blueprintRecordRevision: 1,
          studyPlanRevisionId: g.studyPlanRevisionId,
          studySessionId: g.studySessionId,
          primaryObjectiveId: g.objectiveId,
          sessionContentId: g.sessionContentId,
          contentRevision: 1,
          graphDigest: DIGEST_B,
          observedAncestors: [],
          sourceSnapshotIds: [g.sourceSnapshotId],
          evidenceStatus: 'available',
          admittedAt: NOW + 576,
        },
        teachingEpochPin: EPOCH_PIN,
        now: NOW + 576,
      })).rejects.toThrow(/purged, tombstoned, unaccepted, prohibited, or conflicted source evidence/i)
      await ctx.db.patch(g.sourceSnapshotId, { conflictStatus: 'clear', status: 'evaluated', effectiveStatus: 'user_accepted' })
      await expect(recordReadinessAdmissionSnapshot(ctx, {
        userId: OWNER.tokenIdentifier,
        snapshot: {
          version: LEARN_V2_READINESS_SNAPSHOT_VERSION,
          predicateVersion: LEARN_V2_PREREQUISITE_READINESS_VERSION,
          learningVoidId: g.learningVoidId,
          blueprintRevisionId: g.blueprintRevisionId,
          blueprintRecordRevision: 1,
          studyPlanRevisionId: g.studyPlanRevisionId,
          studySessionId: g.studySessionId,
          primaryObjectiveId: g.objectiveId,
          sessionContentId: g.sessionContentId,
          contentRevision: 1,
          graphDigest: DIGEST_B,
          observedAncestors: [],
          sourceSnapshotIds: [g.sourceSnapshotId],
          evidenceStatus: 'available',
          admittedAt: NOW + 576,
        },
        teachingEpochPin: EPOCH_PIN,
        now: NOW + 576,
      })).rejects.toThrow(/purged, tombstoned, unaccepted, prohibited, or conflicted source evidence/i)
      await ctx.db.patch(g.sourceSnapshotId, { status: 'user_accepted', effectiveStatus: 'user_accepted' })
      await ctx.db.patch(g.sourceIdentityId, { tombstonedAt: NOW + 576 })
      await expect(recordReadinessAdmissionSnapshot(ctx, {
        userId: OWNER.tokenIdentifier,
        snapshot: {
          version: LEARN_V2_READINESS_SNAPSHOT_VERSION,
          predicateVersion: LEARN_V2_PREREQUISITE_READINESS_VERSION,
          learningVoidId: g.learningVoidId,
          blueprintRevisionId: g.blueprintRevisionId,
          blueprintRecordRevision: 1,
          studyPlanRevisionId: g.studyPlanRevisionId,
          studySessionId: g.studySessionId,
          primaryObjectiveId: g.objectiveId,
          sessionContentId: g.sessionContentId,
          contentRevision: 1,
          graphDigest: DIGEST_B,
          observedAncestors: [],
          sourceSnapshotIds: [g.sourceSnapshotId],
          evidenceStatus: 'available',
          admittedAt: NOW + 576,
        },
        teachingEpochPin: EPOCH_PIN,
        now: NOW + 576,
      })).rejects.toThrow(/purged, tombstoned, unaccepted, prohibited, or conflicted source evidence/i)
      await ctx.db.patch(g.sourceIdentityId, { tombstonedAt: undefined })

      // Mismatched blueprintRecordRevision or contentRevision is rejected.
      await expect(recordReadinessAdmissionSnapshot(ctx, {
        userId: OWNER.tokenIdentifier,
        snapshot: {
          version: LEARN_V2_READINESS_SNAPSHOT_VERSION,
          predicateVersion: LEARN_V2_PREREQUISITE_READINESS_VERSION,
          learningVoidId: g.learningVoidId,
          blueprintRevisionId: g.blueprintRevisionId,
          blueprintRecordRevision: 99,
          studyPlanRevisionId: g.studyPlanRevisionId,
          studySessionId: g.studySessionId,
          primaryObjectiveId: g.objectiveId,
          sessionContentId: g.sessionContentId,
          contentRevision: 1,
          graphDigest: DIGEST_B,
          observedAncestors: [],
          sourceSnapshotIds: [g.sourceSnapshotId],
          evidenceStatus: 'available',
          admittedAt: NOW + 576,
        },
        teachingEpochPin: EPOCH_PIN,
        now: NOW + 576,
      })).rejects.toThrow(/blueprintRecordRevision does not match/i)

      await expect(recordReadinessAdmissionSnapshot(ctx, {
        userId: OWNER.tokenIdentifier,
        snapshot: {
          version: LEARN_V2_READINESS_SNAPSHOT_VERSION,
          predicateVersion: LEARN_V2_PREREQUISITE_READINESS_VERSION,
          learningVoidId: g.learningVoidId,
          blueprintRevisionId: g.blueprintRevisionId,
          blueprintRecordRevision: 1,
          studyPlanRevisionId: g.studyPlanRevisionId,
          studySessionId: g.studySessionId,
          primaryObjectiveId: g.objectiveId,
          sessionContentId: g.sessionContentId,
          contentRevision: 99,
          graphDigest: DIGEST_B,
          observedAncestors: [],
          sourceSnapshotIds: [g.sourceSnapshotId],
          evidenceStatus: 'available',
          admittedAt: NOW + 576,
        },
        teachingEpochPin: EPOCH_PIN,
        now: NOW + 576,
      })).rejects.toThrow(/contentRevision does not match/i)

      // Readiness admission snapshot also rejects a session with a mismatched teachingExecutionRef.
      await ctx.db.patch(g.studySessionId, { teachingExecutionRef: mismatchedEpoch })
      await expect(recordReadinessAdmissionSnapshot(ctx, {
        userId: OWNER.tokenIdentifier,
        snapshot: {
          version: LEARN_V2_READINESS_SNAPSHOT_VERSION,
          predicateVersion: LEARN_V2_PREREQUISITE_READINESS_VERSION,
          learningVoidId: g.learningVoidId,
          blueprintRevisionId: g.blueprintRevisionId,
          blueprintRecordRevision: 1,
          studyPlanRevisionId: g.studyPlanRevisionId,
          studySessionId: g.studySessionId,
          primaryObjectiveId: g.objectiveId,
          sessionContentId: g.sessionContentId,
          contentRevision: 1,
          graphDigest: DIGEST_B,
          observedAncestors: [],
          sourceSnapshotIds: [g.sourceSnapshotId],
          evidenceStatus: 'available',
          admittedAt: NOW + 576,
        },
        teachingEpochPin: EPOCH_PIN,
        now: NOW + 576,
      })).rejects.toThrow(/study session teachingEpochPin does not match parent/i)
      await ctx.db.patch(g.studySessionId, { teachingExecutionRef: EPOCH_PIN })

      // Primary objective or duplicate ancestors in observedAncestors are rejected.
      const ancestorObjectiveId = await ctx.db.insert('learnObjectives', {
        userId: OWNER.tokenIdentifier,
        blueprintRevisionId: g.blueprintRevisionId,
        order: 1,
        title: 'Ancestor objective',
      })
      const unstampedProofAttemptId = await ctx.db.insert('masteryAttempts', {
        userId: OWNER.tokenIdentifier,
        blueprintRevisionId: g.blueprintRevisionId,
        objectiveId: ancestorObjectiveId,
        kind: 'independent_application',
        attemptedAt: NOW + 576,
        idempotencyKey: 'unstamped-ancestor-proof-1',
        serverScorePercent: 90,
        usedHint: false,
        usedReveal: false,
      })
      await expect(recordReadinessAdmissionSnapshot(ctx, {
        userId: OWNER.tokenIdentifier,
        snapshot: {
          version: LEARN_V2_READINESS_SNAPSHOT_VERSION,
          predicateVersion: LEARN_V2_PREREQUISITE_READINESS_VERSION,
          learningVoidId: g.learningVoidId,
          blueprintRevisionId: g.blueprintRevisionId,
          blueprintRecordRevision: 1,
          studyPlanRevisionId: g.studyPlanRevisionId,
          studySessionId: g.studySessionId,
          primaryObjectiveId: g.objectiveId,
          sessionContentId: g.sessionContentId,
          contentRevision: 1,
          graphDigest: DIGEST_B,
          observedAncestors: [{
            objectiveId: g.objectiveId,
            state: 'independent',
            recordRevision: 1,
            proofAttemptId: unstampedProofAttemptId,
            proofRevision: 1,
          }],
          sourceSnapshotIds: [g.sourceSnapshotId],
          evidenceStatus: 'available',
          admittedAt: NOW + 577,
        },
        teachingEpochPin: EPOCH_PIN,
        now: NOW + 577,
      })).rejects.toThrow(/primary objective cannot appear/i)

      // Treatment snapshot referencing an unstamped baseline proof attempt is rejected symmetrically.
      await expect(recordReadinessAdmissionSnapshot(ctx, {
        userId: OWNER.tokenIdentifier,
        snapshot: {
          version: LEARN_V2_READINESS_SNAPSHOT_VERSION,
          predicateVersion: LEARN_V2_PREREQUISITE_READINESS_VERSION,
          learningVoidId: g.learningVoidId,
          blueprintRevisionId: g.blueprintRevisionId,
          blueprintRecordRevision: 1,
          studyPlanRevisionId: g.studyPlanRevisionId,
          studySessionId: g.studySessionId,
          primaryObjectiveId: g.objectiveId,
          sessionContentId: g.sessionContentId,
          contentRevision: 1,
          graphDigest: DIGEST_B,
          observedAncestors: [{
            objectiveId: ancestorObjectiveId,
            state: 'independent',
            recordRevision: 1,
            proofAttemptId: unstampedProofAttemptId,
            proofRevision: 1,
          }],
          sourceSnapshotIds: [g.sourceSnapshotId],
          evidenceStatus: 'available',
          admittedAt: NOW + 577,
        },
        teachingEpochPin: EPOCH_PIN,
        now: NOW + 577,
      })).rejects.toThrow(/proof attempt requires symmetric teachingEpochPin and parent teachingExecutionRef/i)

      const foreignProofAttemptId = await ctx.db.insert('masteryAttempts', {
        userId: OWNER.tokenIdentifier,
        blueprintRevisionId: other.blueprintRevisionId,
        objectiveId: other.objectiveId,
        kind: 'independent_application',
        attemptedAt: NOW + 577,
        idempotencyKey: 'foreign-ancestor-proof-1',
        serverScorePercent: 90,
        usedHint: false,
        usedReveal: false,
      })
      await expect(recordReadinessAdmissionSnapshot(ctx, {
        userId: OWNER.tokenIdentifier,
        snapshot: {
          version: LEARN_V2_READINESS_SNAPSHOT_VERSION,
          predicateVersion: LEARN_V2_PREREQUISITE_READINESS_VERSION,
          learningVoidId: g.learningVoidId,
          blueprintRevisionId: g.blueprintRevisionId,
          blueprintRecordRevision: 1,
          studyPlanRevisionId: g.studyPlanRevisionId,
          studySessionId: g.studySessionId,
          primaryObjectiveId: g.objectiveId,
          sessionContentId: g.sessionContentId,
          contentRevision: 1,
          graphDigest: DIGEST_B,
          observedAncestors: [{
            objectiveId: ancestorObjectiveId,
            state: 'independent',
            recordRevision: 1,
            proofAttemptId: foreignProofAttemptId,
            proofRevision: 1,
          }],
          sourceSnapshotIds: [g.sourceSnapshotId],
          evidenceStatus: 'available',
          admittedAt: NOW + 578,
        },
        teachingEpochPin: EPOCH_PIN,
        now: NOW + 578,
      })).rejects.toThrow(/ancestor proof attempt does not belong/i)

      // Committed handoff receipt replays identically and conflicts on changed payload.
      const committed = await recordRevisionHandoffReceipt(ctx, {
        userId: OWNER.tokenIdentifier,
        learningVoidId: g.learningVoidId,
        command: 'blueprint_replacement',
        idempotencyKeyHash: `sha256:${'1'.repeat(64)}`,
        requestDigest: DIGEST_A,
        expectedGuardRevision: settled.guardRevision,
        previousBlueprintRevisionId: g.blueprintRevisionId,
        teachingEpochPin: EPOCH_PIN,
        now: NOW + 600,
      })
      expect(committed.status).toBe('committed')
      const replayed = await recordRevisionHandoffReceipt(ctx, {
        userId: OWNER.tokenIdentifier,
        learningVoidId: g.learningVoidId,
        command: 'blueprint_replacement',
        idempotencyKeyHash: `sha256:${'1'.repeat(64)}`,
        requestDigest: DIGEST_A,
        expectedGuardRevision: settled.guardRevision,
        previousBlueprintRevisionId: g.blueprintRevisionId,
        now: NOW + 700,
      })
      expect(replayed.status).toBe('replay')
      const conflict = await readRevisionHandoffReceipt(ctx, {
        userId: OWNER.tokenIdentifier,
        learningVoidId: g.learningVoidId,
        command: 'blueprint_replacement',
        idempotencyKeyHash: `sha256:${'1'.repeat(64)}`,
        requestDigest: DIGEST_B,
      })
      expect(conflict).toEqual({ status: 'conflict', code: 'idempotency_conflict' })

      // Overflow (>64 active links) fails closed.
      for (let index = 0; index <= LEARN_PROGRESSION_STORAGE_LIMITS.maxActiveProtectedWorkRead; index++) {
        await ctx.db.insert('learnProtectedWorkLinks', {
          userId: OWNER.tokenIdentifier,
          learningVoidId: g.learningVoidId,
          blueprintRevisionId: g.blueprintRevisionId,
          workKind: 'sealed_submission',
          status: 'active',
          guardRevision: settled.guardRevision + 1,
          createdAt: NOW + 800 + index,
          updatedAt: NOW + 800 + index,
        })
      }
      const overflow = await readRevisionReplacementBlockers(ctx, {
        userId: OWNER.tokenIdentifier,
        learningVoidId: g.learningVoidId,
        replacementKind: 'plan_reflow',
      })
      expect(overflow.status).toBe('blocked')
      expect(overflow.reasonCodes).toContain('protected_work_tracking_overflow')
    })
  })

  test('enforces same-Void sibling foreign-key agreement for scoring jobs and assignment-scoped opportunities', async () => {
    const t = convexTest(schema, modules)
    await t.run(async (ctx) => {
      const m = await seedMeasurementStorage(ctx, OWNER.tokenIdentifier)
      const secondPlanRevisionId = await ctx.db.insert('studyPlanRevisions', {
        userId: OWNER.tokenIdentifier,
        studyPlanId: m.studyPlanId,
        learningVoidId: m.learningVoidId,
        blueprintRevisionId: m.scope.blueprintRevisionId,
        revision: 2,
        recordRevision: 1,
        status: 'draft',
        createdAt: NOW,
      })
      const secondSessionId = await ctx.db.insert('studySessions', {
        userId: OWNER.tokenIdentifier,
        studyPlanRevisionId: secondPlanRevisionId,
        primaryObjectiveId: m.scope.objectiveId,
        status: 'ready',
        revision: 1,
        scheduledStartAt: NOW + 1_000,
      })
      const jobDoc = await ctx.db.insert('learnJobs', {
        userId: OWNER.tokenIdentifier,
        learningVoidId: m.learningVoidId,
        blueprintRevisionId: m.scope.blueprintRevisionId,
        studyPlanRevisionId: m.studyPlanRevisionId,
        studySessionId: m.studySessionId,
        assessmentOpportunityId: m.rows.learnAssessmentOpportunities,
        submissionId: m.rows.learnResponses,
        type: 'score_submission',
        status: 'queued',
        revision: 1,
        idempotencyKey: 'sibling-fk-scoring-job',
      })

      // Same-Void scoringJobId whose studyPlanRevisionId, studySessionId, or assessmentOpportunityId disagrees with input is rejected.
      await expect(registerProtectedWorkLink(ctx, {
        userId: OWNER.tokenIdentifier,
        learningVoidId: m.learningVoidId,
        blueprintRevisionId: m.scope.blueprintRevisionId,
        studyPlanRevisionId: secondPlanRevisionId,
        studySessionId: secondSessionId,
        scoringJobId: jobDoc,
        workKind: 'sealed_submission',
        now: NOW + 100,
      })).rejects.toThrow(/scoring job does not match/i)

      const existingOpportunity = (await ctx.db.get(m.rows.learnAssessmentOpportunities))!
      const { _id: _omitOppId, _creationTime: _omitOppCreated, ...oppFields } = existingOpportunity
      const secondOpportunityId = await ctx.db.insert('learnAssessmentOpportunities', {
        ...oppFields,
        delayedCheckId: 'fixture-opportunity-second',
      })
      await expect(registerProtectedWorkLink(ctx, {
        userId: OWNER.tokenIdentifier,
        learningVoidId: m.learningVoidId,
        blueprintRevisionId: m.scope.blueprintRevisionId,
        assessmentOpportunityId: secondOpportunityId,
        scoringJobId: jobDoc,
        workKind: 'sealed_submission',
        now: NOW + 105,
      })).rejects.toThrow(/scoring job does not match/i)

      // Matching sibling references succeed.
      const matchedLink = await registerProtectedWorkLink(ctx, {
        userId: OWNER.tokenIdentifier,
        learningVoidId: m.learningVoidId,
        blueprintRevisionId: m.scope.blueprintRevisionId,
        studyPlanRevisionId: m.studyPlanRevisionId,
        studySessionId: m.studySessionId,
        assessmentOpportunityId: m.rows.learnAssessmentOpportunities,
        submissionId: m.rows.learnResponses,
        scoringJobId: jobDoc,
        workKind: 'sealed_submission',
        now: NOW + 110,
      })
      expect(matchedLink.linkId).toBeDefined()

      // Same-Void assignmentId that disagrees with opportunity.assignmentId is rejected.
      const existingAssignment = (await ctx.db.get(m.rows.learnMeasurementAssignments))!
      const { _id: _omitId, _creationTime: _omitCreated, ...assignmentFields } = existingAssignment
      const secondAssignmentId = await ctx.db.insert('learnMeasurementAssignments', {
        ...assignmentFields,
        assignmentKey: 'episode-second',
      })
      await expect(registerEarnedObligation(ctx, {
        userId: OWNER.tokenIdentifier,
        learningVoidId: m.learningVoidId,
        blueprintRevisionId: m.scope.blueprintRevisionId,
        objectiveId: m.scope.objectiveId,
        assignmentId: secondAssignmentId,
        assessmentOpportunityId: m.rows.learnAssessmentOpportunities,
        obligationKind: 'measurement_day7',
        now: NOW + 120,
      })).rejects.toThrow(/assessment opportunity does not match the scoped assignment/i)

      // Matching assignmentId + assessmentOpportunityId succeeds, and materializeEarnedObligation rejects mismatched opportunity.assignmentId.
      const matchedObligation = await registerEarnedObligation(ctx, {
        userId: OWNER.tokenIdentifier,
        learningVoidId: m.learningVoidId,
        blueprintRevisionId: m.scope.blueprintRevisionId,
        objectiveId: m.scope.objectiveId,
        assignmentId: m.rows.learnMeasurementAssignments,
        assessmentOpportunityId: m.rows.learnAssessmentOpportunities,
        obligationKind: 'measurement_day7',
        now: NOW + 130,
      })
      expect(matchedObligation.obligationId).toBeDefined()

      const secondAssignmentOpportunityId = await ctx.db.insert('learnAssessmentOpportunities', {
        ...oppFields,
        assignmentId: secondAssignmentId,
        delayedCheckId: 'fixture-opportunity-other-assignment',
      })
      await expect(materializeEarnedObligation(ctx, {
        userId: OWNER.tokenIdentifier,
        obligationId: matchedObligation.obligationId,
        assessmentOpportunityId: secondAssignmentOpportunityId,
        now: NOW + 135,
      })).rejects.toThrow(/assessment opportunity does not match the scoped assignment/i)

      const materialized = await materializeEarnedObligation(ctx, {
        userId: OWNER.tokenIdentifier,
        obligationId: matchedObligation.obligationId,
        assessmentOpportunityId: m.rows.learnAssessmentOpportunities,
        now: NOW + 140,
      })
      expect(materialized.obligationId).toBe(matchedObligation.obligationId)
    })
  })

  test('compact-state studySessions round-trip all 6 D2 fields through learnSessionStates and export safe workload metadata only', async () => {
    vi.stubEnv('LEARN_V2_ENABLED', 'false')
    const t = convexTest(schema, modules)
    const g = await seedVoidGraph(t, OWNER.tokenIdentifier, 'compact-sessions')

    const { compactD2SessionId, compactOrdinarySessionId, proofAttemptId, readinessSnapshotId } = await t.run(async (ctx) => {
      const proofAttemptId = await ctx.db.insert('masteryAttempts', {
        userId: OWNER.tokenIdentifier,
        blueprintRevisionId: g.blueprintRevisionId,
        objectiveId: g.objectiveId,
        kind: 'calibration',
        attemptedAt: NOW,
        idempotencyKey: 'compact-session-cal-proof',
        serverScorePercent: 90,
        usedHint: false,
        usedReveal: false,
      })
      const snap = await recordReadinessAdmissionSnapshot(ctx, {
        userId: OWNER.tokenIdentifier,
        snapshot: {
          version: LEARN_V2_READINESS_SNAPSHOT_VERSION,
          predicateVersion: LEARN_V2_PREREQUISITE_READINESS_VERSION,
          learningVoidId: g.learningVoidId,
          blueprintRevisionId: g.blueprintRevisionId,
          blueprintRecordRevision: 1,
          studyPlanRevisionId: g.studyPlanRevisionId,
          studySessionId: g.studySessionId,
          primaryObjectiveId: g.objectiveId,
          sessionContentId: g.sessionContentId,
          contentRevision: 1,
          graphDigest: DIGEST_A,
          observedAncestors: [],
          sourceSnapshotIds: [g.sourceSnapshotId],
          evidenceStatus: 'available',
          admittedAt: NOW + 10,
        },
        now: NOW + 10,
      })

      // 1. Compact-state session with all 6 D2 fields promoted via promoteLearnSession and patched via patchLearnSession.
      const compactD2SessionId = await insertLearnSession(ctx, {
        userId: OWNER.tokenIdentifier,
        studyPlanRevisionId: g.studyPlanRevisionId,
        primaryObjectiveId: g.objectiveId,
        status: 'planned',
        revision: 1,
        scheduledStartAt: NOW + 1_000,
        scheduledEndAt: NOW + 1_900_000,
        schedulerVersion: LEARN_DELAYED_DELIVERY_VERSION,
        effectiveDurationMinutes: 15,
        originalEstimatedMinutes: 90,
        workloadTreatment: 'calibration_compact',
        workloadProofAttemptId: proofAttemptId,
        workloadExpiresAt: NOW + 30 * 86_400_000,
        readinessSnapshotId: snap.snapshotId,
      })
      const insertedD2 = (await ctx.db.get(compactD2SessionId))!
      await promoteLearnSession(ctx, insertedD2)

      // Patching compact-state session preserves existing D2 fields and updates patched ones.
      await patchLearnSession(ctx, compactD2SessionId, {
        status: 'ready',
        revision: 2,
        effectiveDurationMinutes: 75,
        workloadTreatment: 'standard',
      })

      const rawD2 = (await ctx.db.get(compactD2SessionId))!
      expect(rawD2.hasCompactState).toBe(true)
      const hydratedD2 = await readLearnSessionFromOriginal(ctx, rawD2)
      expect(hydratedD2).toMatchObject({
        _id: compactD2SessionId,
        hasCompactState: true,
        status: 'ready',
        revision: 2,
        effectiveDurationMinutes: 75,
        originalEstimatedMinutes: 90,
        workloadTreatment: 'standard',
        workloadProofAttemptId: proofAttemptId,
        workloadExpiresAt: NOW + 30 * 86_400_000,
        readinessSnapshotId: snap.snapshotId,
      })

      // 2. Ordinary compact-state session without D2 fields omits all 6 keys.
      const compactOrdinarySessionId = await insertLearnSession(ctx, {
        userId: OWNER.tokenIdentifier,
        studyPlanRevisionId: g.studyPlanRevisionId,
        primaryObjectiveId: g.objectiveId,
        status: 'planned',
        revision: 1,
        scheduledStartAt: NOW + 2_000,
        schedulerVersion: LEARN_DELAYED_DELIVERY_VERSION,
      })
      const insertedOrdinary = (await ctx.db.get(compactOrdinarySessionId))!
      await promoteLearnSession(ctx, insertedOrdinary)
      const rawOrdinary = (await ctx.db.get(compactOrdinarySessionId))!
      const hydratedOrdinary = await readLearnSessionFromOriginal(ctx, rawOrdinary)
      expect(hydratedOrdinary).toMatchObject({ _id: compactOrdinarySessionId, hasCompactState: true, status: 'planned' })
      expect(hydratedOrdinary).not.toHaveProperty('effectiveDurationMinutes')
      expect(hydratedOrdinary).not.toHaveProperty('originalEstimatedMinutes')
      expect(hydratedOrdinary).not.toHaveProperty('workloadTreatment')
      expect(hydratedOrdinary).not.toHaveProperty('workloadProofAttemptId')
      expect(hydratedOrdinary).not.toHaveProperty('workloadExpiresAt')
      expect(hydratedOrdinary).not.toHaveProperty('readinessSnapshotId')

      return { compactD2SessionId, compactOrdinarySessionId, proofAttemptId, readinessSnapshotId: snap.snapshotId }
    })

    // Personal data export projects safe workload metadata from compact learnSessionStates and withholds internal pointers.
    const authId = await authorizeExport(t.withIdentity(OWNER))
    const exported = await t.withIdentity(OWNER).query(api.dataExport.getUserDataPage, {
      collection: 'studySessions',
      authorizationId: authId,
      paginationOpts: { cursor: null, numItems: 8 },
    })
    const exportedD2 = exported.page.find((row: Record<string, unknown>) => row._id === compactD2SessionId) as Record<string, unknown> | undefined
    const exportedOrdinary = exported.page.find((row: Record<string, unknown>) => row._id === compactOrdinarySessionId) as Record<string, unknown> | undefined
    expect(exportedD2).toMatchObject({
      _id: compactD2SessionId,
      effectiveDurationMinutes: 75,
      originalEstimatedMinutes: 90,
      workloadTreatment: 'standard',
    })
    expect(exportedD2).not.toHaveProperty('workloadProofAttemptId')
    expect(exportedD2).not.toHaveProperty('workloadExpiresAt')
    expect(exportedD2).not.toHaveProperty('readinessSnapshotId')
    expect(JSON.stringify(exportedD2)).not.toContain(proofAttemptId)
    expect(JSON.stringify(exportedD2)).not.toContain(readinessSnapshotId)

    expect(exportedOrdinary).toMatchObject({ _id: compactOrdinarySessionId, status: 'planned' })
    expect(exportedOrdinary).not.toHaveProperty('effectiveDurationMinutes')
    expect(exportedOrdinary).not.toHaveProperty('originalEstimatedMinutes')
    expect(exportedOrdinary).not.toHaveProperty('workloadTreatment')
  })

  test('exports safe metadata only (withholding epoch pins/digests/hashes), invalidates readiness snapshots on source purge, and cleans up in bounded batches of 8 for Void and account deletion', async () => {
    vi.stubEnv('LEARN_V2_ENABLED', 'false')
    const t = convexTest(schema, modules)
    const ownerGraph = await seedVoidGraph(t, OWNER.tokenIdentifier, 'owner', EPOCH_PIN)
    const foreignGraph = await seedVoidGraph(t, FOREIGN.tokenIdentifier, 'foreign', EPOCH_PIN)

    // Ordinary user with no progression records gets zero progressionCollections metadata.
    const foreignMetaBefore = await t.withIdentity(FOREIGN).query(api.dataExport.getExportMetadata, {})
    expect(foreignMetaBefore).not.toHaveProperty('progressionCollections')

    // Seed all 6 D2 progression tables for both owner (>8 rows in learnProtectedWorkLinks to prove multi-batch cleanup!) and foreign.
    const { snapshotId, ownerMasteryAttemptId } = await t.run(async (ctx) => {
      for (const graph of [ownerGraph, foreignGraph]) {
        const userId = graph === ownerGraph ? OWNER.tokenIdentifier : FOREIGN.tokenIdentifier
        await bumpVoidReplacementGuardRevision(ctx, {
          userId,
          learningVoidId: graph.learningVoidId,
          eventKind: 'initialized',
          now: NOW - 10,
        })
        const count = graph === ownerGraph ? 10 : 1
        for (let index = 0; index < count; index++) {
          await registerProtectedWorkLink(ctx, {
            userId,
            learningVoidId: graph.learningVoidId,
            blueprintRevisionId: graph.blueprintRevisionId,
            workKind: 'opened_assessment',
            studySessionId: graph.studySessionId,
            teachingEpochPin: EPOCH_PIN,
            now: NOW + index,
          })
        }
        const obligation = await registerEarnedObligation(ctx, {
          userId,
          learningVoidId: graph.learningVoidId,
          blueprintRevisionId: graph.blueprintRevisionId,
          objectiveId: graph.objectiveId,
          obligationKind: 'measurement_day7',
          teachingEpochPin: EPOCH_PIN,
          now: NOW + 20,
        })
        const committed = await recordRevisionHandoffReceipt(ctx, {
          userId,
          learningVoidId: graph.learningVoidId,
          command: 'plan_reflow',
          idempotencyKeyHash: `sha256:${(userId === OWNER.tokenIdentifier ? '2' : '3').repeat(64)}`,
          requestDigest: DIGEST_A,
          expectedGuardRevision: obligation.guardRevision,
          previousPlanRevisionId: graph.studyPlanRevisionId,
          teachingEpochPin: EPOCH_PIN,
          now: NOW + 30,
        })
        expect(committed.status).toBe('committed')
      }

      const ownerMasteryAttemptId = await ctx.db.insert('masteryAttempts', {
        userId: OWNER.tokenIdentifier,
        blueprintRevisionId: ownerGraph.blueprintRevisionId,
        objectiveId: ownerGraph.objectiveId,
        kind: 'independent_application',
        attemptedAt: NOW + 35,
        idempotencyKey: 'export-mastery-redaction-1',
        serverScorePercent: 60,
        usedHint: false,
        usedReveal: false,
        masteryStateBefore: 'unseen',
        masteryStateAfter: 'needs_review',
        masteryTransitionV2: {
          version: LEARN_V2_MASTERY_TRANSITION_V2_VERSION,
          event: 'unassisted_application_fail',
          reason: 'unassisted_failure_needs_review',
          readinessAttemptAction: 'clear',
          revokesReadiness: true,
        },
        masteryRecordRevision: 1,
      })
      await ctx.db.insert('masteryRecords', {
        userId: OWNER.tokenIdentifier,
        blueprintRevisionId: ownerGraph.blueprintRevisionId,
        objectiveId: ownerGraph.objectiveId,
        scopeKey: 'export-redaction-scope-key',
        state: 'needs_review',
        recordRevision: 1,
        readinessAttemptId: ownerMasteryAttemptId,
        remedialCause: {
          version: LEARN_V2_REMEDIAL_CAUSE_VERSION,
          kind: 'unassisted_application_failure',
          attemptId: ownerMasteryAttemptId,
          scorePercent: 60,
          assisted: false,
          failedCriterionKeys: ['secret-rubric-criterion-canary'],
          misconceptionTags: ['secret-misconception-canary'],
          recordedAt: NOW + 35,
        },
        priorInstructionPin: {
          version: LEARN_V2_PRIOR_INSTRUCTION_PIN_VERSION,
          studySessionId: ownerGraph.studySessionId,
          sessionContentId: ownerGraph.sessionContentId,
          contentRevision: 1,
          blueprintRevisionId: ownerGraph.blueprintRevisionId,
          objectiveId: ownerGraph.objectiveId,
          teachingCaseRefs: ['secret-teaching-case-canary'],
          applicationCaseRef: 'secret-application-case-canary',
          pinnedAt: NOW + 35,
        },
        updatedAt: NOW + 35,
      })

      const snap = await recordReadinessAdmissionSnapshot(ctx, {
        userId: OWNER.tokenIdentifier,
        snapshot: {
          version: LEARN_V2_READINESS_SNAPSHOT_VERSION,
          predicateVersion: LEARN_V2_PREREQUISITE_READINESS_VERSION,
          learningVoidId: ownerGraph.learningVoidId,
          blueprintRevisionId: ownerGraph.blueprintRevisionId,
          blueprintRecordRevision: 1,
          studyPlanRevisionId: ownerGraph.studyPlanRevisionId,
          studySessionId: ownerGraph.studySessionId,
          primaryObjectiveId: ownerGraph.objectiveId,
          sessionContentId: ownerGraph.sessionContentId,
          contentRevision: 1,
          graphDigest: DIGEST_B,
          observedAncestors: [],
          sourceSnapshotIds: [ownerGraph.sourceSnapshotId],
          evidenceStatus: 'available',
          admittedAt: NOW + 40,
        },
        teachingEpochPin: EPOCH_PIN,
        now: NOW + 40,
      })
      return { snapshotId: snap.snapshotId, ownerMasteryAttemptId }
    })

    // Direct export works with flags off, withholds epoch pins/digests/hashes/sourceSnapshotId/mastery internals, and isolates cross-user rows.
    const ownerMeta = await t.withIdentity(OWNER).query(api.dataExport.getExportMetadata, {})
    expect(ownerMeta.progressionCollections).toEqual(expect.arrayContaining([...LEARN_PROGRESSION_COLLECTIONS]))
    const authId = await authorizeExport(t.withIdentity(OWNER))
    for (const collection of LEARN_PROGRESSION_COLLECTIONS) {
      const page = await t.withIdentity(OWNER).query(api.dataExport.getUserDataPage, {
        collection,
        authorizationId: authId,
        paginationOpts: { cursor: null, numItems: 8 },
      })
      expect(page.page.length, collection).toBeGreaterThan(0)
      expect(page.page.length, collection).toBeLessThanOrEqual(8)
      const serialized = JSON.stringify(page.page)
      expect(serialized, `${collection} must withhold epoch pin`).not.toContain(EPOCH_PIN.epochId)
      expect(serialized, `${collection} must withhold epoch digest`).not.toContain(EPOCH_PIN.digest)
      expect(serialized, `${collection} must withhold private digests/hashes`).not.toContain(DIGEST_A)
      expect(serialized, `${collection} must withhold graphDigest`).not.toContain(DIGEST_B)
      expect(serialized, `${collection} must not leak foreign rows`).not.toContain(foreignGraph.learningVoidId)
      if (collection === 'learnReadinessSnapshotSources') {
        expect(serialized, 'learnReadinessSnapshotSources must withhold sourceSnapshotId').not.toContain(ownerGraph.sourceSnapshotId)
      }
    }

    const masteryPage = await t.withIdentity(OWNER).query(api.dataExport.getUserDataPage, {
      collection: 'masteryRecords',
      authorizationId: authId,
      paginationOpts: { cursor: null, numItems: 8 },
    })
    expect(masteryPage.page).toHaveLength(1)
    expect(masteryPage.page[0]).toMatchObject({ state: 'needs_review', recordRevision: 1 })
    expect(masteryPage.page[0]).not.toHaveProperty('remedialCause')
    expect(masteryPage.page[0]).not.toHaveProperty('priorInstructionPin')
    expect(masteryPage.page[0]).not.toHaveProperty('readinessAttemptId')
    const serializedMastery = JSON.stringify(masteryPage.page)
    expect(serializedMastery).not.toContain('secret-rubric-criterion-canary')
    expect(serializedMastery).not.toContain('secret-teaching-case-canary')
    expect(serializedMastery).not.toContain(ownerMasteryAttemptId)

    // Source evidence purge invalidates learnReadinessSnapshots and reverse links without deleting attempts.
    await t.mutation(internal.learnV2Retention.purgeSourceEvidence, {
      userId: OWNER.tokenIdentifier,
      sourceIdentityId: ownerGraph.sourceIdentityId,
    })
    await t.run(async (ctx) => {
      const snap = await ctx.db.get(snapshotId)
      expect(snap?.evidenceStatus).toBe('evidence_unavailable')
      expect(snap?.invalidatedAt).toBeDefined()
      const reverse = await ctx.db.query('learnReadinessSnapshotSources')
        .withIndex('by_userId_and_snapshotId', q => q.eq('userId', OWNER.tokenIdentifier).eq('snapshotId', snapshotId))
        .collect()
      expect(reverse).toHaveLength(1)
      expect(reverse[0]?.invalidatedAt).toBeDefined()
    })

    // Folder/Void deletion drains all 6 progression tables (including >8 rows) in bounded batches of 8.
    for (let step = 0; step < 30; step++) {
      const res = await t.mutation(internal.learnV2Retention.deleteFolderFoundation, {
        userId: OWNER.tokenIdentifier,
        folderId: ownerGraph.folderId,
      })
      if (!res.hasMore) break
    }
    await t.run(async (ctx) => {
      for (const table of LEARN_PROGRESSION_COLLECTIONS) {
        const remaining = await ctx.db.query(table)
          .withIndex('by_userId', q => q.eq('userId', OWNER.tokenIdentifier))
          .collect()
        expect(remaining, `${table} after Void deletion`).toEqual([])
      }
      // Foreign owner rows remain completely intact!
      const foreignGuards = await ctx.db.query('learnVoidReplacementGuards')
        .withIndex('by_userId', q => q.eq('userId', FOREIGN.tokenIdentifier))
        .collect()
      expect(foreignGuards).toHaveLength(1)
    })

    // Account deletion drains all 6 progression tables cleanly for foreign owner.
    await t.mutation(internal.accountDeletion.deleteAccountCascade, { userId: FOREIGN.tokenIdentifier })
    for (let step = 0; step < 60; step++) {
      const res = await t.mutation(internal.accountDeletion.runDeletionBatch, { userId: FOREIGN.tokenIdentifier })
      if (res.state === 'complete' || res.state === 'inactive') break
    }
    await t.run(async (ctx) => {
      for (const table of LEARN_PROGRESSION_COLLECTIONS) {
        const remaining = await ctx.db.query(table)
          .withIndex('by_userId', q => q.eq('userId', FOREIGN.tokenIdentifier))
          .collect()
        expect(remaining, `${table} after account deletion`).toEqual([])
      }
    })
  })
})
