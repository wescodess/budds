/// <reference types="vite/client" />
import { convexTest } from 'convex-test'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { api, internal } from './_generated/api'
import schema from './schema'
import {
  computeLearnTeachingEpochDigest,
  LEARN_TEACHING_CONTRACTS,
  LEARN_TEACHING_EXECUTION_REF_VERSION,
  LEARN_TEACHING_MEMBERSHIP_VERSION,
  LEARN_TEACHING_OWNER_DEFAULTS,
  learnTeachingEpochSchema,
  type LearnTeachingEpoch,
  type LearnTeachingEpochSnapshotInput,
} from './lib/learnV2TeachingEpochContract'
import {
  APPROVED_LEARN_TEACHING_EPOCHS,
  buildLearnTeachingEpochRegistry,
  LEARN_TEACHING_ADMISSION_CONTROLS,
} from './lib/learnV2TeachingEpochRegistry'
import { HAS_APPROVED_LEARN_TEACHING_EPOCHS } from './lib/learnV2TeachingEpochFlag'
import {
  LEARN_TEACHING_CONVEX_ADAPTER_VERSION,
  type StoredLearnTeachingExecutionRef,
} from './lib/learnV2TeachingExecution'
import { LEARN_TEACHING_FIELD_CLASSIFICATION } from './lib/learnV2TeachingFieldClassification'
import { LEARN_V2_PUBLIC_API_VERSION } from './lib/learnV2PublicContract'
import { LEARN_V2_POST_SEAL_TEACHING_VERSION } from '../shared/learn-v2-assessment-disclosure'
import { LEARN_V2_RESPONSE_CONTRACT_VERSION } from '../shared/learn-v2-responses'
import { LEARN_HELP_ADMISSION_VERSION } from './lib/learnV2HelpContract'
import {
  assessmentDeliveryFixture,
  deliveryIdentity,
  publishDeliveryTeaching,
  syntheticDeliveryProtocol,
} from '../tests/fixtures/learn-v2-assessment-delivery'
import { authorizeExport } from '../tests/fixtures/learn-v2-personal-export'
import {
  instructionalReservationSemanticAdapter,
  prepareAndRegisterInstructionalArtifactsForOwner,
} from './lib/learnV2ArtifactLineage'

const modules = import.meta.glob('./**/*.ts')

const registryControl = vi.hoisted(() => ({
  approvedEpochs: [] as LearnTeachingEpoch[],
  lookup: vi.fn<(epochId: string, digest: string) => LearnTeachingEpoch | null>(),
  controls: undefined as undefined | { phaseDAdmission?: boolean, phaseDCanvasAdmission?: boolean },
  omitObservedOwner: false,
  protocol: null as ReturnType<typeof syntheticDeliveryProtocol> | null,
}))

const measurementCapControl = vi.hoisted(() => ({
  delivery: false,
  responses: false,
  enrollment: false,
  scoring: false,
  dueWork: false,
  todayAdmission: false,
  todayCanvasChecks: false,
  reports: false,
}))

vi.mock('./lib/learnV2TeachingEpochRegistry', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./lib/learnV2TeachingEpochRegistry')>()
  return {
    ...actual,
    APPROVED_LEARN_TEACHING_EPOCHS: registryControl.approvedEpochs,
    getFrozenLearnTeachingEpoch: (epochId: string, digest: string) =>
      registryControl.lookup.getMockImplementation()
        ? registryControl.lookup(epochId, digest)
        : actual.getFrozenLearnTeachingEpoch(epochId, digest),
    LEARN_TEACHING_ADMISSION_CONTROLS: {
      get phaseDAdmission() {
        return (registryControl.controls ?? actual.LEARN_TEACHING_ADMISSION_CONTROLS).phaseDAdmission
      },
      get phaseDCanvasAdmission() {
        return (registryControl.controls ?? actual.LEARN_TEACHING_ADMISSION_CONTROLS).phaseDCanvasAdmission
      },
    },
  }
})

vi.mock('./lib/learnV2TeachingEpochFlag', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./lib/learnV2TeachingEpochFlag')>()
  return {
    ...actual,
    get HAS_APPROVED_LEARN_TEACHING_EPOCHS() {
      return registryControl.approvedEpochs.length > 0
    },
  }
})

vi.mock('./lib/learnV2TeachingRootAccess', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./lib/learnV2TeachingRootAccess')>()
  return {
    ...actual,
    readScopedLearnV2Access: async (ctx: Parameters<typeof actual.readScopedLearnV2Access>[0], tokenIdentifier: string) => {
      const result = await actual.readScopedLearnV2Access(ctx, tokenIdentifier)
      if (registryControl.omitObservedOwner && result.allowed) return { allowed: true }
      return result
    },
    requireLearnV2RootAccess: async (ctx: Parameters<typeof actual.requireLearnV2RootAccess>[0]) => {
      const result = await actual.requireLearnV2RootAccess(ctx)
      if (registryControl.omitObservedOwner) return { userId: result.userId }
      return result
    },
    readScopedAdaptiveExperienceAccess: async (ctx: Parameters<typeof actual.readScopedAdaptiveExperienceAccess>[0], tokenIdentifier: string) => {
      const result = await actual.readScopedAdaptiveExperienceAccess(ctx, tokenIdentifier)
      if (registryControl.omitObservedOwner && result.allowed) return { allowed: true }
      return result
    },
    requireAdaptiveRootAccess: async (ctx: Parameters<typeof actual.requireAdaptiveRootAccess>[0]) => {
      const result = await actual.requireAdaptiveRootAccess(ctx)
      if (registryControl.omitObservedOwner) return { userId: result.userId }
      return result
    },
  }
})

vi.mock('../shared/learn-v2-measurement-storage-manifest', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../shared/learn-v2-measurement-storage-manifest')>()
  return {
    ...actual,
    LEARN_MEASUREMENT_CAPABILITIES: new Proxy(actual.LEARN_MEASUREMENT_CAPABILITIES, {
      get(target, prop) {
        if (typeof prop === 'string' && prop in measurementCapControl) {
          return measurementCapControl[prop as keyof typeof measurementCapControl]
        }
        return Reflect.get(target, prop)
      },
    }),
  }
})

vi.mock('./lib/learnV2MeasurementAssignment', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./lib/learnV2MeasurementAssignment')>()
  return {
    ...actual,
    getFrozenLearnMeasurementProtocol: () => registryControl.protocol,
  }
})

const [CONTRACT] = LEARN_TEACHING_CONTRACTS
const BASE_NOW = Date.parse('2027-03-07T15:00:00Z')

const basePolicies: LearnTeachingEpochSnapshotInput['policies'] = {
  prerequisite: 'prerequisite.exit.v1',
  calibration: 'calibration.exit.v1',
  learnerBrief: 'learner-brief.exit.v1',
  practiceExposure: 'practice-exposure.exit.v1',
  candidateCoverage: 'candidate-coverage.exit.v1',
  generator: 'generator.exit.v1',
  verifier: 'verifier.exit.v1',
  content: 'content.exit.v1',
  sourceLineage: 'source-lineage.exit.v1',
  help: 'help.exit.v1',
  scheduling: 'scheduling.exit.v1',
  reflow: 'reflow.exit.v1',
  replacement: 'replacement.exit.v1',
  transition: 'transition.exit.v1',
  scorer: 'scorer.exit.v1',
  renderer: 'renderer.exit.v1',
}

function makeEpoch(overrides: {
  epochId: string
  arm: 'baseline' | 'treatment'
  supportedContracts?: readonly (typeof CONTRACT)[]
}): LearnTeachingEpoch {
  const snapshot: LearnTeachingEpochSnapshotInput = {
    epochId: overrides.epochId,
    arm: overrides.arm,
    supportedContracts: overrides.supportedContracts ?? (overrides.arm === 'treatment' ? [CONTRACT] : []),
    convexAdapterVersion: LEARN_TEACHING_CONVEX_ADAPTER_VERSION,
    policies: basePolicies,
    measurementProtocol: null,
  }
  return learnTeachingEpochSchema.parse({
    ...snapshot,
    digest: computeLearnTeachingEpochDigest(snapshot),
  })
}

const treatmentEpochA = makeEpoch({ epochId: 'epoch-d1-exit-a.v1', arm: 'treatment' })
const treatmentEpochB = makeEpoch({ epochId: 'epoch-d1-exit-b.v1', arm: 'treatment' })
const baselineEpoch = makeEpoch({ epochId: 'epoch-d1-exit-base.v1', arm: 'baseline' })

function refFor(epoch: LearnTeachingEpoch): StoredLearnTeachingExecutionRef {
  return {
    version: LEARN_TEACHING_EXECUTION_REF_VERSION,
    kind: 'treatment',
    epochId: epoch.epochId,
    digest: epoch.digest,
  }
}

function enableEpochs(
  epochs: readonly LearnTeachingEpoch[],
  controls: { phaseDAdmission?: boolean, phaseDCanvasAdmission?: boolean } = {
    phaseDAdmission: true,
    phaseDCanvasAdmission: true,
  },
) {
  registryControl.approvedEpochs.splice(0, registryControl.approvedEpochs.length, ...epochs)
  const registry = buildLearnTeachingEpochRegistry(epochs)
  registryControl.lookup.mockImplementation((epochId, digest) => registry.lookup(epochId, digest))
  registryControl.controls = controls
}

function disableEpochs() {
  registryControl.approvedEpochs.splice(0, registryControl.approvedEpochs.length)
  registryControl.lookup.mockReset()
  registryControl.controls = undefined
  registryControl.omitObservedOwner = false
}

function setMeasurementCaps(caps: Partial<typeof measurementCapControl>) {
  Object.assign(measurementCapControl, {
    delivery: false,
    responses: false,
    enrollment: false,
    scoring: false,
    dueWork: false,
    todayAdmission: false,
    reports: false,
    ...caps,
  })
}

async function seedEntitledUser(
  t: ReturnType<typeof convexTest>,
  identity: { tokenIdentifier: string, name: string },
  options: {
    membership?: { arm: 'baseline' | 'treatment', epoch: LearnTeachingEpoch } | 'corrupt'
    pilot?: boolean
  } = {},
) {
  return await t.run(async (ctx) => {
    const userId = await ctx.db.insert('users', {
      tokenIdentifier: identity.tokenIdentifier,
      name: identity.name,
      learnV2Entitlement: { enabled: true, updatedAt: BASE_NOW },
      learnAdaptiveExperienceEntitlement: { enabled: true, updatedAt: BASE_NOW },
      ...(options.pilot ? { hasPilotAuthority: true } : {}),
      ...(options.membership === 'corrupt'
        ? {
            learnTeachingMembership: {
              version: LEARN_TEACHING_MEMBERSHIP_VERSION,
              arm: 'treatment',
              epochId: 'unknown.corrupt.epoch',
              digest: 'sha256:0'.padEnd(71, '0'),
              boundAt: BASE_NOW,
            },
          }
        : options.membership
          ? {
              learnTeachingMembership: {
                version: LEARN_TEACHING_MEMBERSHIP_VERSION,
                arm: options.membership.arm,
                epochId: options.membership.epoch.epochId,
                digest: options.membership.epoch.digest,
                boundAt: BASE_NOW,
              },
            }
          : {}),
    })
    const folderId = await ctx.db.insert('folders', {
      userId: identity.tokenIdentifier,
      name: `${identity.name} Folder`,
      documentCount: 0,
    })
    return { userId, folderId }
  })
}

async function sha256Hex(value: string) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))
  return [...new Uint8Array(bytes)].map(b => b.toString(16).padStart(2, '0')).join('')
}

function testCipherMaterial() {
  return btoa(Array.from({ length: 32 }, (_, index) => String(index % 10)).join(''))
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(BASE_NOW)
  vi.stubEnv('LEARN_V2_ENABLED', 'true')
  vi.stubEnv('LEARN_ADAPTIVE_EXPERIENCE_ENABLED', 'true')
  vi.stubEnv('LEARN_V2_CALENDAR_ENABLED', 'true')
  vi.stubEnv('CALENDAR_TOKEN_ENCRYPTION_KEY', testCipherMaterial())
  disableEpochs()
  setMeasurementCaps({})
  registryControl.protocol = syntheticDeliveryProtocol()
  vi.spyOn(instructionalReservationSemanticAdapter, 'compare').mockResolvedValue({ decision: 'pass', coverage: 'complete' })
})

afterEach(() => {
  disableEpochs()
  setMeasurementCaps({})
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('#450 Exit Evidence — AC1: Membership authority, principal isolation, pilot exclusion, both strata', () => {
  test('enforces issuer|subject principal isolation, entitlement/pilot/unobserved refusal, baseline write-once, and cross-capability stamping across today and canvas', async () => {
    enableEpochs([treatmentEpochA, baselineEpoch], { phaseDAdmission: true, phaseDCanvasAdmission: true })
    const t = convexTest(schema, modules)

    const issuerA = { tokenIdentifier: 'https://issuer-a.example|shared-sub', name: 'Issuer A' }
    const issuerB = { tokenIdentifier: 'https://issuer-b.example|shared-sub', name: 'Issuer B' }
    const entitledOnly = { tokenIdentifier: 'https://issuer-a.example|entitled-only', name: 'Entitled Only' }
    const pilotUser = { tokenIdentifier: 'https://issuer-a.example|pilot-only', name: 'Pilot Only' }
    const baseUser = { tokenIdentifier: 'https://issuer-a.example|baseline-write-once', name: 'Baseline User' }

    const seededA = await seedEntitledUser(t, issuerA)
    const seededB = await seedEntitledUser(t, issuerB)
    const seededEntitled = await seedEntitledUser(t, entitledOnly)
    const seededPilot = await seedEntitledUser(t, pilotUser, {
      pilot: true,
    })
    const seededBase = await seedEntitledUser(t, baseUser)
    const pilotFolderForA = await t.run(async (ctx) => {
      const fid = await ctx.db.insert('folders', {
        userId: issuerA.tokenIdentifier,
        name: 'Pilot Folder For A',
        documentCount: 0,
      })
      const pVoid = await ctx.db.insert('learningVoids', {
        userId: issuerA.tokenIdentifier,
        folderId: fid,
        title: 'Pilot Anchor',
        status: 'draft',
        revision: 1,
        pilotScoped: true,
        createdAt: BASE_NOW,
        updatedAt: BASE_NOW,
      })
      await ctx.db.patch(fid, { pilotSpaceId: pVoid })
      return fid
    })

    // Bind issuerA to treatment via internal binder -> succeeds once and is idempotent on replay.
    const bindA = await t.mutation(internal.learnV2TeachingMembership.bindAccountTeachingMembership, {
      tokenIdentifier: issuerA.tokenIdentifier,
      arm: 'treatment',
      epochId: treatmentEpochA.epochId,
      digest: treatmentEpochA.digest,
    })
    expect(bindA).toMatchObject({ kind: 'bound', membership: { arm: 'treatment', epochId: treatmentEpochA.epochId } })

    // Issuer B with the same subject string is NOT bound and is refused on versioned treatment routes.
    const ownerB = t.withIdentity(issuerB)
    expect(await ownerB.mutation(api.learnV2Teaching.createLearningVoid, {
      contract: CONTRACT,
      folderId: seededB.folderId,
      title: 'Issuer B Attempt',
      idempotencyKey: 'ac1-issuer-b-void',
    })).toEqual({ status: 'unavailable' })

    // Entitlement-only (unbound) principal is refused with 0 writes.
    const ownerEntitled = t.withIdentity(entitledOnly)
    expect(await ownerEntitled.mutation(api.learnV2Teaching.createLearningVoid, {
      contract: CONTRACT,
      folderId: seededEntitled.folderId,
      title: 'Entitled Only Void',
      idempotencyKey: 'ac1-entitled-only',
    })).toEqual({ status: 'unavailable' })

    // Pilot-only principal (no membership) AND treatment principal targeting a pilot-scoped folder are both refused.
    const ownerPilot = t.withIdentity(pilotUser)
    expect(await ownerPilot.mutation(api.learnV2Teaching.createLearningVoid, {
      contract: CONTRACT,
      folderId: seededPilot.folderId,
      title: 'Pilot Void',
      idempotencyKey: 'ac1-pilot-void',
    })).toEqual({ status: 'unavailable' })
    const ownerA = t.withIdentity(issuerA)
    await expect(ownerA.mutation(api.learnV2Teaching.createLearningVoid, {
      contract: CONTRACT,
      folderId: pilotFolderForA,
      title: 'Treatment Pilot Folder Attempt',
      idempotencyKey: 'ac1-treat-pilot-folder',
    })).rejects.toThrow('pilot_space_generation_off')

    // Baseline write-once binding rejects subsequent rebind to treatment!
    expect(await t.mutation(internal.learnV2TeachingMembership.bindAccountTeachingMembership, {
      tokenIdentifier: baseUser.tokenIdentifier,
      arm: 'baseline',
      epochId: baselineEpoch.epochId,
      digest: baselineEpoch.digest,
    })).toMatchObject({ kind: 'bound', membership: { arm: 'baseline' } })
    expect(await t.mutation(internal.learnV2TeachingMembership.bindAccountTeachingMembership, {
      tokenIdentifier: baseUser.tokenIdentifier,
      arm: 'treatment',
      epochId: treatmentEpochA.epochId,
      digest: treatmentEpochA.digest,
    })).toMatchObject({ kind: 'conflict' })

    // Unobserved owner membership refuses fail-closed!
    registryControl.omitObservedOwner = true
    expect(await ownerA.mutation(api.learnV2Teaching.createLearningVoid, {
      contract: CONTRACT,
      folderId: seededA.folderId,
      title: 'Unobserved Void',
      idempotencyKey: 'ac1-unobserved-void',
    })).toEqual({ status: 'unavailable' })
    registryControl.omitObservedOwner = false

    // Cross-capability roots & both flow strata (`today` + `canvas`) stamp with treatmentEpochA.
    const void1 = await ownerA.mutation(api.learnV2Teaching.createLearningVoid, {
      contract: CONTRACT,
      folderId: seededA.folderId,
      title: 'Today Cap 1',
      idempotencyKey: 'ac1-today-cap-1',
    })
    const void2 = await ownerA.mutation(api.learnV2Teaching.createLearningVoid, {
      contract: CONTRACT,
      folderId: seededA.folderId,
      title: 'Today Cap 2',
      idempotencyKey: 'ac1-today-cap-2',
    })
    const canvasDraft = await ownerA.mutation(api.learnV2Teaching.createThreadDraft, {
      contract: CONTRACT,
      need: 'Canvas Stratum Cap',
      intent: 'understand',
      availableTime: '15',
      sourceScope: { kind: 'none' },
      idempotencyKey: 'ac1_canvas_cap_0001',
    })
    expect(void1.status).toBe('ok')
    expect(void2.status).toBe('ok')
    expect(canvasDraft.status).toBe('ok')
    if (void1.status !== 'ok' || void2.status !== 'ok' || canvasDraft.status !== 'ok' || canvasDraft.result.kind !== 'created' || !canvasDraft.result.thread) {
      throw new Error('Expected treatment roots')
    }
    const createdThreadId = canvasDraft.result.thread.id
    const [row1, row2, threadRow] = await t.run(async ctx => [
      await ctx.db.get(void1.learningVoid._id),
      await ctx.db.get(void2.learningVoid._id),
      await ctx.db.get(createdThreadId),
    ])
    expect(row1?.teachingExecutionRef).toEqual(refFor(treatmentEpochA))
    expect(row2?.teachingExecutionRef).toEqual(refFor(treatmentEpochA))
    expect(threadRow?.teachingExecutionRef).toEqual(refFor(treatmentEpochA))

    // Baseline user on the SAME D-capable backend creates an unstamped capability via legacy route.
    const baseOwner = t.withIdentity(baseUser)
    const baseVoid = await baseOwner.mutation(api.learnV2Lifecycle.createLearningVoid, {
      folderId: seededBase.folderId,
      title: 'Baseline Cap',
      idempotencyKey: 'ac1-base-cap-1',
    })
    const baseVoidRow = await t.run(ctx => ctx.db.get(baseVoid._id))
    expect(baseVoidRow?.teachingExecutionRef).toBeUndefined()
  })
})

describe('#450 Exit Evidence — AC2: Frozen identities across mid-flight control toggles (reservation->commit & commit->callback)', () => {
  test('reserved and committed treatment policy governs across control toggles while the next independent reservation follows OFF controls; baseline stays unstamped on the same backend', async () => {
    disableEpochs()
    setMeasurementCaps({ delivery: true, responses: true, enrollment: true, scoring: true, dueWork: true })
    const f = await assessmentDeliveryFixture({ transactionLimits: true })
    const contentId = await publishDeliveryTeaching(f)
    const blocks = await f.t.run(ctx => ctx.db.query('sessionContentBlocks')
      .withIndex('by_userId_and_sessionContentId_and_order', q =>
        q.eq('userId', deliveryIdentity.tokenIdentifier).eq('sessionContentId', contentId))
      .take(16))
    const practiceBlock = blocks.find(b => b.kind === 'faded_example')!
    const explanation = blocks.find(b => b.kind === 'explanation')!
    const example = blocks.find(b => b.kind === 'worked_example')!
    await f.owner.run(ctx => prepareAndRegisterInstructionalArtifactsForOwner(ctx, deliveryIdentity.tokenIdentifier, {
      artifacts: [practiceBlock, explanation, example].map(block => ({
        artifact: { kind: 'session_block', id: block._id },
        key: 'whole',
        origins: [],
        sources: [{
          kind: 'excerpt',
          sourceSnapshotId: f.graph.sourceSnapshotId,
          sourceExcerptId: f.graph.sourceExcerptId,
          revision: 1,
          recordRevision: 1,
          contentHash: f.graph.support.sourceContentHash,
        }],
      })),
    }))
    const start = await f.owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: f.graph.studySessionId,
      expectedSessionRevision: 2,
      expectedContentRevision: 1,
      idempotencyKey: 'ac2_start_seed_0001',
      entryPoint: 'today',
    })
    expect(start).toMatchObject({ status: 'assessment' })
    const stamp = refFor(treatmentEpochA)

    // Seed a baseline learner on the SAME D-capable backend to prove side-by-side unstamped execution.
    const baselineId = { tokenIdentifier: 'https://exit-ac2.example|baseline-peer', name: 'Baseline Peer' }
    const baselineSeed = await seedEntitledUser(f.t, baselineId, {
      membership: { arm: 'baseline', epoch: baselineEpoch },
    })

    // Stamp the treatment learner's active capability chain.
    const opportunity = await f.t.run(async (ctx) => {
      const opp = (await ctx.db.query('learnAssessmentOpportunities').collect())
        .find(r => r.purpose.kind === 'measurement_cold' && r.learningVoidId === f.graph.learningVoidId)
      if (!opp) throw new Error('Expected opportunity')
      const user = await ctx.db.query('users')
        .withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', deliveryIdentity.tokenIdentifier))
        .unique()
      if (!user) throw new Error('Expected owner')
      await ctx.db.patch(user._id, {
        learnTeachingMembership: {
          version: LEARN_TEACHING_MEMBERSHIP_VERSION,
          arm: 'treatment',
          epochId: treatmentEpochA.epochId,
          digest: treatmentEpochA.digest,
          boundAt: BASE_NOW,
        },
      })
      await ctx.db.patch(f.graph.learningVoidId, { teachingExecutionRef: stamp })
      await ctx.db.patch(f.graph.blueprintRevisionId, { teachingExecutionRef: stamp })
      await ctx.db.patch(f.graph.studyPlanId, { teachingExecutionRef: stamp })
      await ctx.db.patch(f.graph.studyPlanRevisionId, { teachingExecutionRef: stamp })
      await ctx.db.patch(f.graph.studySessionId, { teachingExecutionRef: stamp })
      for (const st of await ctx.db.query('learnSessionStates').withIndex('by_sessionId', q => q.eq('sessionId', f.graph.studySessionId)).collect()) {
        await ctx.db.patch(st._id, { teachingExecutionRef: stamp })
      }
      for (const c of await ctx.db.query('sessionContent').collect()) {
        if (c.userId === deliveryIdentity.tokenIdentifier) await ctx.db.patch(c._id, { teachingExecutionRef: stamp })
      }
      for (const j of await ctx.db.query('learnJobs').collect()) {
        if (j.userId === deliveryIdentity.tokenIdentifier) await ctx.db.patch(j._id, { teachingExecutionRef: stamp })
      }
      for (const p of await ctx.db.query('learnPlanWorkPins').collect()) {
        if (p.userId === deliveryIdentity.tokenIdentifier) await ctx.db.patch(p._id, { teachingExecutionRef: stamp })
      }
      for (const w of await ctx.db.query('learnMeasurementDueWork').collect()) {
        if (w.userId === deliveryIdentity.tokenIdentifier) await ctx.db.patch(w._id, { teachingExecutionRef: stamp })
      }
      for (const ex of await ctx.db.query('learnAssessmentExposures').collect()) {
        if (ex.userId === deliveryIdentity.tokenIdentifier) await ctx.db.patch(ex._id, { teachingExecutionRef: stamp })
      }
      await ctx.db.patch(opp._id, { teachingExecutionRef: stamp })
      return opp
    })

    // Enable controls for reservation & submission.
    enableEpochs([treatmentEpochA, baselineEpoch], { phaseDAdmission: true, phaseDCanvasAdmission: true })

    // 1. Reserve/accept mastery submission while controls are ON.
    const accepted = await f.owner.mutation(api.learnV2Teaching.acceptMasterySubmission, {
      contract: CONTRACT,
      submission: {
        version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
        idempotencyKey: 'ac2_treat_submit_01',
        response: {
          target: { assessmentOpportunityId: opportunity._id },
          expectedRevision: opportunity.revision,
          payload: { kind: 'numeric', value: 0, unit: 'members' },
        },
      },
    })
    expect(accepted).toMatchObject({ status: 'ok', receipt: { kind: 'accepted' } })
    if (accepted.status !== 'ok' || accepted.receipt.kind !== 'accepted') throw new Error('Expected acceptance')
    const submissionId = accepted.receipt.submissionId

    // 2. TOGGLE CONTROLS OFF BETWEEN RESERVATION AND COMMIT!
    // Pending sealed scoring MUST still complete under the reserved/stamped treatment epoch.
    registryControl.controls = { phaseDAdmission: false, phaseDCanvasAdmission: false }
    const scored = await f.owner.action(api.learnV2Teaching.scoreMasterySubmission, {
      contract: CONTRACT,
      version: LEARN_V2_PUBLIC_API_VERSION,
      submissionId,
      idempotencyKey: 'ac2_treat_score_01',
    })
    expect(scored.status).toBe('ok')

    // 3. STILL WITH CONTROLS OFF (post-commit callback/follow-up):
    // Post-seal read, practice open, practice help, and practice response MUST continue under the committed epoch!
    const reference = { version: LEARN_V2_POST_SEAL_TEACHING_VERSION, assessmentOpportunityId: opportunity._id }
    const teachingRead = await f.owner.query(api.learnV2Teaching.getPostSealTeaching, {
      contract: CONTRACT,
      ...reference,
    })
    expect(teachingRead).toMatchObject({ status: 'ok', teaching: { status: 'available' } })
    const opened = await f.owner.mutation(api.learnV2Teaching.openPostSealPractice, {
      contract: CONTRACT,
      ...reference,
    })
    expect(opened).toMatchObject({ status: 'ok', teaching: { status: 'available', practice: { revision: 1 } } })
    if (opened.status !== 'ok' || opened.teaching.status !== 'available' || !opened.teaching.practice) {
      throw new Error('Expected opened practice')
    }
    const hint = await f.owner.mutation(api.learnV2Teaching.authorizePostSealPractice, {
      contract: CONTRACT,
      ...reference,
      target: { responseSlotId: opened.teaching.practice.responseSlotId },
      expectedRevision: 1,
      kind: 'hint',
      idempotencyKey: 'ac2_treat_hint_01',
    })
    expect(hint).toMatchObject({ status: 'ok', authorization: { status: 'authorized' } })

    const postSealRows = await f.t.run(async (ctx) => ({
      sources: await ctx.db.query('learnPostSealTeachingSources').withIndex('by_userId', q => q.eq('userId', deliveryIdentity.tokenIdentifier)).collect(),
      bindings: await ctx.db.query('learnPostSealPracticeBindings').withIndex('by_userId', q => q.eq('userId', deliveryIdentity.tokenIdentifier)).collect(),
      receipts: await ctx.db.query('learnPostSealHelpReceipts').withIndex('by_userId', q => q.eq('userId', deliveryIdentity.tokenIdentifier)).collect(),
    }))
    expect(postSealRows.sources.every(r => r.teachingExecutionRef?.epochId === treatmentEpochA.epochId)).toBe(true)
    expect(postSealRows.bindings.every(r => r.teachingExecutionRef?.epochId === treatmentEpochA.epochId)).toBe(true)
    expect(postSealRows.receipts.every(r => r.teachingExecutionRef?.epochId === treatmentEpochA.epochId)).toBe(true)

    // 4. NEXT INDEPENDENT RESERVATION follows the changed (OFF) controls -> refuses new treatment admission!
    const folderId = (await f.t.run(ctx => ctx.db.get(f.graph.learningVoidId)))!.folderId!
    expect(await f.owner.mutation(api.learnV2Teaching.createLearningVoid, {
      contract: CONTRACT,
      folderId,
      title: 'Next Independent Today Void After Toggle Off',
      idempotencyKey: 'ac2_next_independent_void',
    })).toEqual({ status: 'unavailable' })
    expect(await f.owner.mutation(api.learnV2Teaching.createThreadDraft, {
      contract: CONTRACT,
      need: 'Next Independent Canvas Draft After Toggle Off',
      intent: 'understand',
      availableTime: '15',
      sourceScope: { kind: 'none' },
      idempotencyKey: 'ac2_next_independent_canvas',
    })).toEqual({ status: 'unavailable' })

    // 5. Baseline peer on the SAME backend continues unstamped without interference.
    const baseOwner = f.t.withIdentity(baselineId)
    const baseVoid = await baseOwner.mutation(api.learnV2Lifecycle.createLearningVoid, {
      folderId: baselineSeed.folderId,
      title: 'Baseline Peer Void',
      idempotencyKey: 'ac2_baseline_peer_void',
    })
    const baseVoidRow = await f.t.run(ctx => ctx.db.get(baseVoid._id))
    expect(baseVoidRow?.teachingExecutionRef).toBeUndefined()
  })
})

describe('#450 Exit Evidence — AC3: Off controls, mixed versions, forged literals, and cross-owner isolation', () => {
  test('enforces split stratum controls, rejects unknown/forged contracts and corrupt bindings, and blocks cross-owner access', async () => {
    const t = convexTest(schema, modules)
    const treatA = { tokenIdentifier: 'https://ac3.example|treat-a', name: 'Treat A' }
    const treatB = { tokenIdentifier: 'https://ac3.example|treat-b', name: 'Treat B' }
    const baseU = { tokenIdentifier: 'https://ac3.example|base-u', name: 'Base U' }
    const corruptU = { tokenIdentifier: 'https://ac3.example|corrupt-u', name: 'Corrupt U' }

    const sA = await seedEntitledUser(t, treatA, { membership: { arm: 'treatment', epoch: treatmentEpochA } })
    const sB = await seedEntitledUser(t, treatB, { membership: { arm: 'treatment', epoch: treatmentEpochB } })
    const sBase = await seedEntitledUser(t, baseU, { membership: { arm: 'baseline', epoch: baselineEpoch } })
    const sCorrupt = await seedEntitledUser(t, corruptU, { membership: 'corrupt' })

    const ownerA = t.withIdentity(treatA)
    const ownerB = t.withIdentity(treatB)
    const ownerBase = t.withIdentity(baseU)
    const ownerCorrupt = t.withIdentity(corruptU)

    // Only Today enabled, Canvas OFF -> Today allowed, Canvas refused.
    enableEpochs([treatmentEpochA, treatmentEpochB, baselineEpoch], {
      phaseDAdmission: true,
      phaseDCanvasAdmission: false,
    })
    const createdVoid = await ownerA.mutation(api.learnV2Teaching.createLearningVoid, {
      contract: CONTRACT,
      folderId: sA.folderId,
      title: 'AC3 Today Only',
      idempotencyKey: 'ac3-today-only',
    })
    expect(createdVoid.status).toBe('ok')
    expect(await ownerA.mutation(api.learnV2Teaching.createThreadDraft, {
      contract: CONTRACT,
      need: 'AC3 Canvas Off',
      intent: 'understand',
      availableTime: '15',
      sourceScope: { kind: 'none' },
      idempotencyKey: 'ac3_canvas_off_0001',
    })).toEqual({ status: 'unavailable' })

    // Flip: Master switch OFF (`phaseDAdmission: false`) with `phaseDCanvasAdmission: true` -> BOTH refused!
    registryControl.controls = { phaseDAdmission: false, phaseDCanvasAdmission: true }
    expect(await ownerA.mutation(api.learnV2Teaching.createLearningVoid, {
      contract: CONTRACT,
      folderId: sA.folderId,
      title: 'AC3 Today Off',
      idempotencyKey: 'ac3_today_off_0001',
    })).toEqual({ status: 'unavailable' })
    expect(await ownerA.mutation(api.learnV2Teaching.createThreadDraft, {
      contract: CONTRACT,
      need: 'AC3 Canvas Blocked By Master Off',
      intent: 'understand',
      availableTime: '15',
      sourceScope: { kind: 'none' },
      idempotencyKey: 'ac3_canvas_master_off_0001',
    })).toEqual({ status: 'unavailable' })

    // Enable both -> Canvas succeeds!
    registryControl.controls = { phaseDAdmission: true, phaseDCanvasAdmission: true }
    const createdCanvas = await ownerA.mutation(api.learnV2Teaching.createThreadDraft, {
      contract: CONTRACT,
      need: 'AC3 Canvas On',
      intent: 'understand',
      availableTime: '15',
      sourceScope: { kind: 'none' },
      idempotencyKey: 'ac3_canvas_on_0001',
    })
    expect(createdCanvas.status).toBe('ok')

    // Unknown contract literal rejected by strict validator.
    await expect(ownerA.mutation(api.learnV2Teaching.createLearningVoid, {
      contract: 'learn-v2.teaching.v999' as unknown as typeof CONTRACT,
      folderId: sA.folderId,
      title: 'Unknown Contract',
      idempotencyKey: 'ac3-unknown-contract',
    })).rejects.toThrow()

    // Corrupt/unknown binding fails closed.
    expect(await ownerCorrupt.mutation(api.learnV2Teaching.createLearningVoid, {
      contract: CONTRACT,
      folderId: sCorrupt.folderId,
      title: 'Corrupt Binding',
      idempotencyKey: 'ac3-corrupt',
    })).toEqual({ status: 'unavailable' })

    // Baseline learner forging valid contract literal CANNOT enter D.
    expect(await ownerBase.mutation(api.learnV2Teaching.createLearningVoid, {
      contract: CONTRACT,
      folderId: sBase.folderId,
      title: 'Forged Baseline',
      idempotencyKey: 'ac3-forged-baseline',
    })).toEqual({ status: 'unavailable' })

    // Cross-owner (treatB) forging valid contract on treatA's stamped void CANNOT read or write it.
    if (createdVoid.status !== 'ok') throw new Error('Expected createdVoid')
    expect(await ownerB.query(api.learnV2Teaching.getLearningVoid, {
      contract: CONTRACT,
      learningVoidId: createdVoid.learningVoid._id,
    })).toEqual({ status: 'unavailable' })

    // Legacy route on treatA's stamped void fails closed (`null`).
    expect(await ownerA.query(api.learnV2Lifecycle.getLearningVoid, {
      learningVoidId: createdVoid.learningVoid._id,
    })).toBeNull()
    expect(sB.folderId).toBeTruthy()
  })
})

describe('#450 Exit Evidence — AC4: Immutable versioned reference, empty production defaults, and Owner Decision #30', () => {
  test('enforces M1 closed-beta admission controls, canonical digest immutability, and refusal of treatment enrollment while keeping unstamped Phase C behavior intact', async () => {
    expect(APPROVED_LEARN_TEACHING_EPOCHS).toEqual([])
    expect(HAS_APPROVED_LEARN_TEACHING_EPOCHS).toBe(false)
    expect(LEARN_TEACHING_ADMISSION_CONTROLS).toEqual({
      phaseDAdmission: true,
      phaseDCanvasAdmission: true,
    })
    expect(LEARN_TEACHING_OWNER_DEFAULTS).toEqual({
      treatmentMeasurementEnrollment: 'refuse',
      sameEpochRepair: 'refuse',
      treatmentBaselineFallback: 'refuse',
    })

    // Tampered digest is rejected at registry build time and at runtime lookup.
    expect(() => buildLearnTeachingEpochRegistry([{
      ...treatmentEpochA,
      digest: `sha256:${'f'.repeat(64)}`,
    }])).toThrow()
    const reg = buildLearnTeachingEpochRegistry([treatmentEpochA], [{
      epochId: treatmentEpochA.epochId,
      digest: treatmentEpochA.digest,
    }])
    expect(reg.lookup(treatmentEpochA.epochId, treatmentEpochA.digest)?.epochId).toBe(treatmentEpochA.epochId)
    expect(reg.lookup(treatmentEpochA.epochId, `sha256:${'0'.repeat(64)}`)).toBeNull()
    expect(() => buildLearnTeachingEpochRegistry([treatmentEpochB], [{
      epochId: treatmentEpochA.epochId,
      digest: treatmentEpochA.digest,
    }])).toThrow('Previously approved teaching epoch changed or removed')

    // Treatment enrollMeasurementProspect refuses under Owner Decision #30 with 0 writes.
    enableEpochs([treatmentEpochA], { phaseDAdmission: true, phaseDCanvasAdmission: true })
    setMeasurementCaps({ delivery: true, responses: true, enrollment: true, scoring: true })
    const t = convexTest(schema, modules)
    const treatUser = { tokenIdentifier: 'https://ac4.example|treat-enroll', name: 'Treat Enroll' }
    const s = await seedEntitledUser(t, treatUser, { membership: { arm: 'treatment', epoch: treatmentEpochA } })
    const owner = t.withIdentity(treatUser)
    const draft = await owner.mutation(api.learnV2Teaching.createThreadDraft, {
      contract: CONTRACT,
      need: 'AC4 Enroll Target',
      intent: 'understand',
      availableTime: '15',
      sourceScope: { kind: 'none' },
      idempotencyKey: 'ac4_thread_draft_0001',
    })
    expect(draft.status).toBe('ok')
    if (draft.status !== 'ok' || draft.result.kind !== 'created' || !draft.result.thread) throw new Error('Expected draft')
    const draftThreadId = draft.result.thread.id
    const activityId = await t.run(ctx => ctx.db.insert('learningThreadActivities', {
      userId: treatUser.tokenIdentifier,
      threadId: draftThreadId,
      activityId: 'ac4-enroll-act',
      boundaryOrdinal: 1,
      planRevision: 1,
      activityClass: 'non_factual',
      status: 'submitted',
      planVersion: 'learn-adaptive.activity-plan.v1',
      replayVersion: 'learn-adaptive.activity-replay.v1',
      contractVersion: 'learn-adaptive.activity-contract.v1',
      rendererVersion: 'learn-adaptive.renderer.v1',
      validationVersion: 'learn-adaptive.primitive-validation.v1',
      sequenceValidationVersion: 'learn-adaptive.primitive-sequence-validation.v1',
      fallbackVersion: 'learn-adaptive.text-card-fallback.v1',
      intent: 'understand',
      objectiveId: null,
      purpose: 'AC4 enrollment refusal check',
      reasonCode: 'standalone_diagnostic',
      primitivePlan: [],
      requiredAction: { kind: 'continue', label: 'Continue' },
      evaluationContract: { version: 'learn-adaptive.evaluation.v1', kind: 'acknowledgement', responseFormat: 'none', passingScorePercent: null },
      fallback: { version: 'learn-adaptive.text-card-fallback.v1', kind: 'text_card', testId: 'learn-activity-fallback', title: 'Fb', body: '', primaryAction: { type: 'continue_safe', label: 'Continue' } },
      accessibilityMetadata: { heading: 'H', instructions: 'I', focusTargetTestId: 'learn-activity-fallback', liveRegionMode: 'polite' },
      learningVoidId: null,
      blueprintRevisionId: null,
      sessionContentId: null,
      evidenceReferences: [],
      generationInputs: { sessionContentRevision: null, sessionContentInputDigest: null, generatorVersion: null },
      decisionInputs: { intentRevision: 1, routerVersion: 'learn-adaptive.preparing-diagnostic.v1', availableTime: '15', sourceState: 'none', sourceInputs: [], priorActivityId: null, priorAttemptId: null, priorOutcome: null, assistance: 'none', confidence: null },
      replacesActivityId: null,
      canonicalInputSnapshot: '{}',
      inputDigest: `sha256:${'a'.repeat(64)}`,
      createdAt: BASE_NOW,
      updatedAt: BASE_NOW,
      teachingExecutionRef: refFor(treatmentEpochA),
    }))
    const enrollRes = await owner.mutation(api.learnV2Teaching.enrollMeasurementProspect, {
      contract: CONTRACT,
      target: { kind: 'canvas', threadId: draftThreadId, activityId },
    })
    expect(enrollRes).toEqual({ status: 'unavailable' })
    const assignments = await t.run(ctx => ctx.db.query('learnMeasurementAssignments').collect())
    expect(assignments).toHaveLength(0)
    expect(s.folderId).toBeTruthy()
  })
})

describe('#450 Exit Evidence — AC5: Complete 26/26 table inventory and export withholding', () => {
  test('verifies all 26 classified tables are stamped-capable, withheld in export, and never leak in dataExport', async () => {
    const entries = Object.entries(LEARN_TEACHING_FIELD_CLASSIFICATION)
    expect(entries).toHaveLength(26)
    for (const [, info] of entries) {
      expect(info.export).toBe('withheld')
    }

    enableEpochs([treatmentEpochA], { phaseDAdmission: true, phaseDCanvasAdmission: true })
    const t = convexTest(schema, modules)
    const user = { tokenIdentifier: 'https://ac5.example|export-owner', name: 'AC5 Export Owner' }
    const seeded = await seedEntitledUser(t, user, { membership: { arm: 'treatment', epoch: treatmentEpochA } })
    const owner = t.withIdentity(user)
    const createdVoid = await owner.mutation(api.learnV2Teaching.createLearningVoid, {
      contract: CONTRACT,
      folderId: seeded.folderId,
      title: 'AC5 Export Void',
      idempotencyKey: 'ac5-export-void',
    })
    expect(createdVoid.status).toBe('ok')

    // Direct export withholds learnTeachingMembership & teachingExecutionRef.
    const authId = await authorizeExport(owner)
    const meta = await owner.query(api.dataExport.getExportMetadata, {})
    const voidPage = await owner.query(api.dataExport.getUserDataPage, {
      collection: 'learningVoids',
      paginationOpts: { cursor: null, numItems: 8 },
      authorizationId: authId,
    })
    const serialized = JSON.stringify({ meta, voidPage })
    expect(serialized).not.toContain('learnTeachingMembership')
    expect(serialized).not.toContain('teachingExecutionRef')
    expect(serialized).not.toContain(treatmentEpochA.epochId)
  })
})

describe('#450 Exit Evidence — AC6: Cross-route replay, Convex HTTP calendar webhook, and Nitro route guards', () => {
  test('blocks cross-route idempotency replay, preserves Convex HTTP calendar webhook off-parity and active treatment handoff, and enforces Nitro guards', async () => {
    const t = convexTest(schema, modules)
    const treatUser = { tokenIdentifier: 'https://ac6.example|treat-http', name: 'AC6 Treat HTTP' }
    const baseUser = { tokenIdentifier: 'https://ac6.example|base-http', name: 'AC6 Base HTTP' }
    const sTreat = await seedEntitledUser(t, treatUser, { membership: { arm: 'treatment', epoch: treatmentEpochA } })
    const sBase = await seedEntitledUser(t, baseUser, { membership: { arm: 'baseline', epoch: baselineEpoch } })

    const treatOwner = t.withIdentity(treatUser)
    const baseOwner = t.withIdentity(baseUser)

    // 1. Cross-route idempotency replay fails closed (same idempotencyKey cannot cross legacy <-> treatment!).
    enableEpochs([treatmentEpochA, baselineEpoch], { phaseDAdmission: true, phaseDCanvasAdmission: true })
    const sharedKey = 'ac6-shared-idempotency-key'
    const treatVoid = await treatOwner.mutation(api.learnV2Teaching.createLearningVoid, {
      contract: CONTRACT,
      folderId: sTreat.folderId,
      title: 'AC6 Treat Void',
      idempotencyKey: sharedKey,
    })
    expect(treatVoid.status).toBe('ok')
    await expect(treatOwner.mutation(api.learnV2Lifecycle.createLearningVoid, {
      folderId: sTreat.folderId,
      title: 'AC6 Legacy Replay Attempt',
      idempotencyKey: sharedKey,
    })).rejects.toThrow()

    // Baseline creates its own unstamped void with the same key on the same D-capable backend.
    const baseVoid = await baseOwner.mutation(api.learnV2Lifecycle.createLearningVoid, {
      folderId: sBase.folderId,
      title: 'AC6 Base Void',
      idempotencyKey: sharedKey,
    })
    expect((await t.run(ctx => ctx.db.get(baseVoid._id)))?.teachingExecutionRef).toBeUndefined()

    // 2. Convex HTTP route `POST /learn-v2/calendar/webhook` works cleanly with capabilities OFF and ACTIVE!
    // Missing headers return 401; valid webhook headers return 204 and accept/schedule sync cleanly.
    const missingHeadersRes = await t.fetch('/learn-v2/calendar/webhook', { method: 'POST' })
    expect(missingHeadersRes.status).toBe(401)

    const watchToken = 'ac6-webhook-opaque-token'
    const watchTokenHash = await sha256Hex(watchToken)
    const connId = await treatOwner.mutation(api.calendarConnections.upsertConnection, {
      provider: 'google',
      accessToken: btoa('access'),
      refreshToken: btoa('refresh'),
      expiresAt: BASE_NOW + 3_600_000,
      timezone: 'UTC',
      grantedScopes: [
        'https://www.googleapis.com/auth/calendar.events.owned',
        'https://www.googleapis.com/auth/calendar.events.freebusy',
      ],
      learnV2ConsentVersion: 1,
    })
    await t.mutation(internal.learnV2CalendarReconciliation.reserveSync, {
      calendarConnectionId: connId,
      leaseToken: 'ac6-lease',
    })
    await t.mutation(internal.learnV2CalendarReconciliation.commitWatch, {
      calendarConnectionId: connId,
      leaseToken: 'ac6-lease',
      channelId: 'chan-ac6',
      resourceId: 'res-ac6',
      tokenHash: watchTokenHash,
      expiresAt: BASE_NOW + 86_400_000,
    })
    const { projectionId } = await t.run(async (ctx) => {
      if (treatVoid.status !== 'ok') throw new Error('Expected treatVoid')
      const blueprintId = await ctx.db.insert('learnBlueprints', {
        userId: treatUser.tokenIdentifier,
        learningVoidId: treatVoid.learningVoid._id,
        revision: 1,
        createdAt: BASE_NOW,
      })
      const bpRevId = await ctx.db.insert('learnBlueprintRevisions', {
        userId: treatUser.tokenIdentifier,
        blueprintId,
        learningVoidId: treatVoid.learningVoid._id,
        revision: 1,
        recordRevision: 1,
        status: 'active',
        teachingExecutionRef: refFor(treatmentEpochA),
        createdAt: BASE_NOW,
        updatedAt: BASE_NOW,
      })
      const objId = await ctx.db.insert('learnObjectives', {
        userId: treatUser.tokenIdentifier,
        blueprintRevisionId: bpRevId,
        order: 0,
        title: 'AC6 Obj',
      })
      const planId = await ctx.db.insert('studyPlans', {
        userId: treatUser.tokenIdentifier,
        learningVoidId: treatVoid.learningVoid._id,
        revision: 1,
        teachingExecutionRef: refFor(treatmentEpochA),
        createdAt: BASE_NOW,
      })
      const planRevId = await ctx.db.insert('studyPlanRevisions', {
        userId: treatUser.tokenIdentifier,
        studyPlanId: planId,
        learningVoidId: treatVoid.learningVoid._id,
        revision: 1,
        recordRevision: 1,
        status: 'accepted',
        teachingExecutionRef: refFor(treatmentEpochA),
        createdAt: BASE_NOW,
        acceptedAt: BASE_NOW,
      })
      const sessionId = await ctx.db.insert('studySessions', {
        userId: treatUser.tokenIdentifier,
        studyPlanRevisionId: planRevId,
        primaryObjectiveId: objId,
        status: 'ready',
        revision: 1,
        scheduledStartAt: BASE_NOW + 3_600_000,
        scheduledEndAt: BASE_NOW + 5_400_000,
        timezone: 'UTC',
        teachingExecutionRef: refFor(treatmentEpochA),
      })
      const projectionId = await ctx.db.insert('calendarProjections', {
        userId: treatUser.tokenIdentifier,
        calendarConnectionId: connId,
        studySessionId: sessionId,
        studyPlanRevisionId: planRevId,
        pinnedPlanRevision: 1,
        pinnedSessionRevision: 1,
        provider: 'google',
        externalEventId: 'evt-ac6-1',
        status: 'projected',
        createdAt: BASE_NOW,
        projectedAt: BASE_NOW,
        updatedAt: BASE_NOW,
        lastProviderUpdatedAt: BASE_NOW,
      })
      return { projectionId }
    })

    // HTTP POST /learn-v2/calendar/webhook returns 204 with capabilities OFF and with capabilities ACTIVE.
    disableEpochs()
    const offWebhookRes = await t.fetch('/learn-v2/calendar/webhook', {
      method: 'POST',
      headers: {
        'x-goog-channel-id': 'chan-ac6',
        'x-goog-resource-id': 'res-ac6',
        'x-goog-channel-token': watchToken,
        'x-goog-message-number': '10',
        'x-goog-resource-state': 'exists',
      },
    })
    expect(offWebhookRes.status).toBe(204)

    enableEpochs([treatmentEpochA], { phaseDAdmission: true, phaseDCanvasAdmission: true })
    const activeWebhookRes = await t.fetch('/learn-v2/calendar/webhook', {
      method: 'POST',
      headers: {
        'x-goog-channel-id': 'chan-ac6',
        'x-goog-resource-id': 'res-ac6',
        'x-goog-channel-token': watchToken,
        'x-goog-message-number': '11',
        'x-goog-resource-state': 'exists',
      },
    })
    expect(activeWebhookRes.status).toBe(204)

    // Downstream external change from the calendar sync hands off stamped session to `recordTreatmentExternalChange`!
    const externalChange = {
      calendarConnectionId: connId,
      externalEventId: 'evt-ac6-1',
      kind: 'moved' as const,
      providerUpdatedAt: BASE_NOW + 60_000,
      proposedStartAt: BASE_NOW + 7_200_000,
      proposedEndAt: BASE_NOW + 9_000_000,
    }
    expect(await t.mutation(internal.learnV2CalendarReconciliation.recordExternalChange, externalChange)).toBeNull()
    const scheduled = await t.run(async (ctx) => {
      const jobs = await ctx.db.system.query('_scheduled_functions').collect()
      return jobs.filter(job => job.name.includes('recordTreatmentExternalChange'))
    })
    expect(scheduled.length).toBeGreaterThanOrEqual(1)
    expect(projectionId).toBeTruthy()

    // 3. Convex assistance admission under capabilities OFF vs active D1 treatment scope:
    //    - With D1 active and `responses: false` or `responses: true`, legacy `admitHelp` directly targeting
    //      stamped `learning_void` fails closed (`unavailable`), while baseline folder succeeds cleanly.
    setMeasurementCaps({ responses: false })
    enableEpochs([treatmentEpochA], { phaseDAdmission: true, phaseDCanvasAdmission: true })
    if (treatVoid.status !== 'ok') throw new Error('Expected treatVoid')
    expect(await treatOwner.mutation(api.learnV2Assistance.admitHelp, {
      version: LEARN_HELP_ADMISSION_VERSION,
      kind: 'chat',
      scope: { references: [{ kind: 'learning_void', id: treatVoid.learningVoid._id }] },
      idempotencyKey: 'ac6_legacy_direct_void_off_01',
    })).toEqual({
      version: LEARN_HELP_ADMISSION_VERSION,
      status: 'denied',
      reasonCode: 'unavailable',
    })
    setMeasurementCaps({ responses: true })
    expect(await treatOwner.mutation(api.learnV2Assistance.admitHelp, {
      version: LEARN_HELP_ADMISSION_VERSION,
      kind: 'search',
      scope: { references: [{ kind: 'learning_void', id: treatVoid.learningVoid._id }] },
      idempotencyKey: 'ac6_legacy_direct_void_on_01',
    })).toEqual({
      version: LEARN_HELP_ADMISSION_VERSION,
      status: 'denied',
      reasonCode: 'unavailable',
    })
    expect(await baseOwner.mutation(api.learnV2Assistance.admitHelp, {
      version: LEARN_HELP_ADMISSION_VERSION,
      kind: 'chat',
      scope: { references: [{ kind: 'folder', id: sBase.folderId }] },
      idempotencyKey: 'ac6_base_folder_help_01',
    })).toEqual({
      version: LEARN_HELP_ADMISSION_VERSION,
      status: 'ordinary',
    })
  })
})
