/// <reference types="vite/client" />
import { convexTest } from 'convex-test'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { api, internal } from './_generated/api'
import type { Id } from './_generated/dataModel'
import schema from './schema'
import {
  computeLearnTeachingEpochDigest,
  LEARN_TEACHING_OWNER_DEFAULTS,
  LEARN_TEACHING_CONTRACTS,
  LEARN_TEACHING_EXECUTION_REF_VERSION,
  LEARN_TEACHING_MEMBERSHIP_VERSION,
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
import { LEARN_V2_MEASUREMENT_REPORT_QUERY_VERSION, LEARN_V2_MEASUREMENT_REPORT_VERSION } from '../shared/learn-v2-measurement-report'
import {
  learnPostSealHelpReceiptStorageSchema,
  learnPostSealPracticeBindingStorageSchema,
  learnPostSealTeachingSourceStorageSchema,
} from '../shared/learn-v2-post-seal-storage'
import { assessmentDeliveryFixture, deliveryIdentity, publishDeliveryTeaching, syntheticDeliveryProtocol } from '../tests/fixtures/learn-v2-assessment-delivery'
import { canvasFamilyFixture } from '../tests/fixtures/learn-v2-canvas'
import { authorizeExport } from '../tests/fixtures/learn-v2-personal-export'
import { createLearnScorerRegistry, sealLearnScorerConfiguration } from './lib/learnV2ScorerConfig'
import { instructionalReservationSemanticAdapter, prepareAndRegisterInstructionalArtifactsForOwner } from './lib/learnV2ArtifactLineage'
import { collectNonLedgerOpenChecks, hasOpenLearnHelp } from './lib/learnV2HelpAdmission'
import { LEARN_REPORT_APPROVALS } from './lib/learnV2MeasurementReportAccess'
import { deleteMeasurementVoidBatch } from './lib/learnV2MeasurementRetention'
import { purgePostSealSourceLink } from './lib/learnV2PostSealRetention'
import { privacyDigest } from './lib/learnV2ResponsePrivacy'
import { getLearnSession } from './lib/learnV2SessionStates'
import { ADAPTIVE_V2_PILOT_MANIFEST } from '../shared/adaptive-v2-pilot-policy'

const modules = import.meta.glob(['./**/*.ts', '!./**/*.test.ts'])

const registryControl = vi.hoisted(() => ({
  lookup: vi.fn<(epochId: string, digest: string) => unknown>(),
  approvedEpochs: [] as unknown[],
  controls: undefined as { phaseDAdmission?: boolean, phaseDCanvasAdmission?: boolean } | undefined,
  measurementCaps: {
    delivery: false,
    responses: false,
    enrollment: false,
    scoring: false,
    dueWork: false,
    todayAdmission: false,
    todayCanvasChecks: false,
    reports: false,
  },
  protocol: null as unknown,
  scorer: null as unknown,
  actualApprovedEpochs: [] as readonly unknown[],
  actualControls: { phaseDAdmission: false as boolean | undefined, phaseDCanvasAdmission: false as boolean | undefined },
}))

vi.mock('./lib/learnV2TeachingEpochFlag', () => ({
  get HAS_APPROVED_LEARN_TEACHING_EPOCHS() {
    return registryControl.approvedEpochs.length > 0
  },
}))

vi.mock('./lib/learnV2TeachingEpochRegistry', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./lib/learnV2TeachingEpochRegistry')>()
  registryControl.actualApprovedEpochs = actual.APPROVED_LEARN_TEACHING_EPOCHS
  registryControl.actualControls = {
    phaseDAdmission: actual.LEARN_TEACHING_ADMISSION_CONTROLS.phaseDAdmission,
    phaseDCanvasAdmission: actual.LEARN_TEACHING_ADMISSION_CONTROLS.phaseDCanvasAdmission,
  }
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

vi.mock('../shared/learn-v2-measurement-storage-manifest', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../shared/learn-v2-measurement-storage-manifest')>()
  return {
    ...actual,
    LEARN_MEASUREMENT_CAPABILITIES: new Proxy(actual.LEARN_MEASUREMENT_CAPABILITIES, {
      get(target, prop) {
        if (typeof prop === 'string' && prop in registryControl.measurementCaps) {
          return registryControl.measurementCaps[prop as keyof typeof registryControl.measurementCaps]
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

vi.mock('./lib/learnV2MeasurementScorerInventory', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./lib/learnV2MeasurementScorerInventory')>()
  return {
    ...actual,
    getLearnMeasurementScorer: async (binding?: { configurationId: string }) => {
      const scorer = registryControl.scorer as { registry: unknown, saved: unknown, legacy?: { binding: { configurationId: string } } } | null
      if (!scorer) return await actual.getLearnMeasurementScorer(binding as never)
      return scorer.legacy && scorer.legacy.binding.configurationId === binding?.configurationId
        ? { ...scorer, saved: scorer.legacy }
        : scorer
    },
  }
})

const [CONTRACT] = LEARN_TEACHING_CONTRACTS
const BASE_NOW = Date.parse('2027-03-07T15:00:00Z')
const ORIGINAL_ADAPTIVE_MANIFEST = structuredClone(ADAPTIVE_V2_PILOT_MANIFEST)
const SLICE6_TABLES = [
  'learnPostSealTeachingSources',
  'learnPostSealPracticeBindings',
  'learnPostSealHelpReceipts',
] as const

const basePolicies: LearnTeachingEpochSnapshotInput['policies'] = {
  prerequisite: 'prerequisite.fixture.v1',
  calibration: 'calibration.fixture.v1',
  learnerBrief: 'learner-brief.fixture.v1',
  practiceExposure: 'practice-exposure.fixture.v1',
  candidateCoverage: 'candidate-coverage.fixture.v1',
  generator: 'generator.v1',
  verifier: 'verifier.v1',
  content: 'content.v1',
  sourceLineage: 'source-lineage.v1',
  help: 'help.v1',
  scheduling: 'scheduling.v1',
  reflow: 'reflow.v1',
  replacement: 'replacement.v1',
  transition: 'transition.v1',
  scorer: 'scorer.v1',
  renderer: 'renderer.v1',
}

function makeEpoch(overrides: {
  epochId: string
  arm: 'baseline' | 'treatment'
  helpPolicy?: string
}): LearnTeachingEpoch {
  const snapshot: LearnTeachingEpochSnapshotInput = {
    epochId: overrides.epochId,
    arm: overrides.arm,
    supportedContracts: overrides.arm === 'treatment' ? [CONTRACT] : [],
    convexAdapterVersion: LEARN_TEACHING_CONVEX_ADAPTER_VERSION,
    policies: overrides.helpPolicy ? { ...basePolicies, help: overrides.helpPolicy } : basePolicies,
    measurementProtocol: null,
  }
  return learnTeachingEpochSchema.parse({
    ...snapshot,
    digest: computeLearnTeachingEpochDigest(snapshot),
  })
}

const treatmentEpochA = makeEpoch({ epochId: 'd1.slice6.treat.a.v1', arm: 'treatment', helpPolicy: 'help.v1' })
const treatmentEpochB = makeEpoch({ epochId: 'd1.slice6.treat.b.v1', arm: 'treatment', helpPolicy: 'help.v2' })
const baselineEpoch = makeEpoch({ epochId: 'd1.slice6.base.v1', arm: 'baseline' })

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
}

function setMeasurementCaps(caps: Partial<typeof registryControl.measurementCaps>) {
  Object.assign(registryControl.measurementCaps, {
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

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(BASE_NOW)
  vi.stubEnv('LEARN_V2_ENABLED', 'true')
  disableEpochs()
  setMeasurementCaps({})
  registryControl.protocol = syntheticDeliveryProtocol()
  registryControl.scorer = null
  LEARN_REPORT_APPROVALS.length = 0
  vi.spyOn(instructionalReservationSemanticAdapter, 'compare').mockResolvedValue({ decision: 'pass', coverage: 'complete' })
})

afterEach(() => {
  Object.assign(ADAPTIVE_V2_PILOT_MANIFEST, structuredClone(ORIGINAL_ADAPTIVE_MANIFEST))
  disableEpochs()
  setMeasurementCaps({})
  LEARN_REPORT_APPROVALS.length = 0
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

/**
 * Seeds a complete, real post-seal runtime fixture (blocks, claims, supports, artifact lineages,
 * separate-case validation, opportunity, accepted submission, and optional score) stamped with
 * `epoch` so every Slice 6 post-seal, assistance, retention, and export path exercises live Convex code.
 */
async function seedStampedPostSealFixture(options: {
  epoch: LearnTeachingEpoch
  pass?: boolean
  score?: boolean
  openCheck?: boolean
  extraEpochs?: readonly LearnTeachingEpoch[]
}) {
  // 1. Seed the real assessment delivery graph while capabilities are enabled on unstamped rows first,
  //    then stamp the full parent/assessment/response graph atomically to the treatment epoch before
  //    enabling D1 treatment epochs (simulating a treatment-created graph).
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
    idempotencyKey: 'slice6_start_seed_0001',
    entryPoint: 'today',
  })
  expect(start).toMatchObject({ status: 'assessment' })

  const opportunity = (await f.t.run(ctx => ctx.db.query('learnAssessmentOpportunities').take(16)))
    .find(row => row.purpose.kind === 'measurement_cold' && row.learningVoidId === f.graph.learningVoidId)!
  const stamp = refFor(options.epoch)

  // Stamp the entire parent graph (slices 2-5) and bind the user to the treatment epoch.
  await f.t.run(async (ctx) => {
    const user = (await ctx.db.query('users')
      .withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', deliveryIdentity.tokenIdentifier))
      .unique())!
    await ctx.db.patch(user._id, {
      learnTeachingMembership: {
        version: LEARN_TEACHING_MEMBERSHIP_VERSION,
        arm: 'treatment',
        epochId: options.epoch.epochId,
        digest: options.epoch.digest,
        boundAt: BASE_NOW,
      },
    })
    await ctx.db.patch(f.graph.learningVoidId, { teachingExecutionRef: stamp })
    await ctx.db.patch(f.graph.blueprintRevisionId, { teachingExecutionRef: stamp })
    await ctx.db.patch(f.graph.studyPlanId, { teachingExecutionRef: stamp })
    await ctx.db.patch(f.graph.studyPlanRevisionId, { teachingExecutionRef: stamp })
    await ctx.db.patch(f.graph.studySessionId, { teachingExecutionRef: stamp })
    const sessionStates = await ctx.db.query('learnSessionStates')
      .withIndex('by_sessionId', q => q.eq('sessionId', f.graph.studySessionId))
      .take(4)
    for (const st of sessionStates) await ctx.db.patch(st._id, { teachingExecutionRef: stamp })
    const contents = await ctx.db.query('sessionContent')
      .withIndex('by_userId_and_studySessionId_and_revision', q => q.eq('userId', deliveryIdentity.tokenIdentifier).eq('studySessionId', f.graph.studySessionId))
      .take(8)
    for (const c of contents) await ctx.db.patch(c._id, { teachingExecutionRef: stamp })
    const jobs = await ctx.db.query('learnJobs')
      .withIndex('by_userId', q => q.eq('userId', deliveryIdentity.tokenIdentifier))
      .take(32)
    for (const j of jobs) await ctx.db.patch(j._id, { teachingExecutionRef: stamp })
    const pins = (await ctx.db.query('learnPlanWorkPins').collect())
      .filter(p => p.userId === deliveryIdentity.tokenIdentifier)
    for (const p of pins) await ctx.db.patch(p._id, { teachingExecutionRef: stamp })
    const dueWork = (await ctx.db.query('learnMeasurementDueWork').collect())
      .filter(w => w.userId === deliveryIdentity.tokenIdentifier)
    for (const w of dueWork) await ctx.db.patch(w._id, { teachingExecutionRef: stamp })
    const exposures = (await ctx.db.query('learnAssessmentExposures').collect())
      .filter(ex => ex.userId === deliveryIdentity.tokenIdentifier)
    for (const ex of exposures) await ctx.db.patch(ex._id, { teachingExecutionRef: stamp })
    await ctx.db.patch(opportunity._id, { teachingExecutionRef: stamp })
  })

  // Now enable D1 treatment epochs!
  enableEpochs([options.epoch, ...(options.extraEpochs ?? [])], {
    phaseDAdmission: true,
    phaseDCanvasAdmission: true,
  })

  if (options.openCheck) {
    return { ...f, contentId, opportunity, stamp, submissionId: null as Id<'learnResponses'> | null, reference: { version: LEARN_V2_POST_SEAL_TEACHING_VERSION, assessmentOpportunityId: opportunity._id } }
  }

  // Accept submission through versioned treatment endpoint `learnV2Teaching:acceptMasterySubmission`!
  const correct = await f.t.run(async (ctx) => {
    if (opportunity.assessmentPins.kind !== 'measurement') throw new Error('Expected measurement')
    const spec = await ctx.db.get(opportunity.assessmentPins.itemPins.scoringSpecId)
    if (spec?.payload?.kind !== 'numeric') throw new Error('Expected numeric key')
    return spec.payload.expected
  })
  const accepted = await f.owner.mutation(api.learnV2Teaching.acceptMasterySubmission, {
    contract: CONTRACT,
    submission: {
      version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
      idempotencyKey: 'slice6_treat_accept_0001',
      response: {
        target: { assessmentOpportunityId: opportunity._id },
        expectedRevision: opportunity.revision,
        payload: { kind: 'numeric', value: options.pass ? correct : 0, unit: 'members' },
      },
    },
  })
  expect(accepted).toMatchObject({ status: 'ok', receipt: { kind: 'accepted' } })
  if (accepted.status !== 'ok' || accepted.receipt.kind !== 'accepted') throw new Error('Expected treatment acceptance')
  const submissionId = accepted.receipt.submissionId

  if (options.score) {
    const scored = await f.owner.action(api.learnV2Teaching.scoreMasterySubmission, {
      contract: CONTRACT,
      version: LEARN_V2_PUBLIC_API_VERSION,
      submissionId,
      idempotencyKey: 'slice6_treat_score_0001',
    })
    expect(scored.status).toBe('ok')
  }

  const reference = { version: LEARN_V2_POST_SEAL_TEACHING_VERSION, assessmentOpportunityId: opportunity._id }
  return { ...f, contentId, opportunity, stamp, submissionId, reference }
}

describe('D1 Slice 6: 26/26 schema completeness, storage validation, and M1 closed-beta controls', () => {
  test('declares optional teachingExecutionRef on all 26/26 classified tables and exposes M1 closed-beta defaults', () => {
    expect(Object.keys(LEARN_TEACHING_FIELD_CLASSIFICATION)).toHaveLength(26)
    expect(registryControl.actualApprovedEpochs).toHaveLength(1)
    expect(APPROVED_LEARN_TEACHING_EPOCHS).toEqual([])
    expect(HAS_APPROVED_LEARN_TEACHING_EPOCHS).toBe(false)
    expect(registryControl.actualControls).toEqual({
      phaseDAdmission: true,
      phaseDCanvasAdmission: true,
    })
    expect(LEARN_TEACHING_ADMISSION_CONTROLS).toEqual({
      phaseDAdmission: true,
      phaseDCanvasAdmission: true,
    })
    expect(LEARN_TEACHING_OWNER_DEFAULTS.treatmentMeasurementEnrollment).toBe('refuse')

    const hasOptionalFieldOnAllBranches = (val: unknown, field: string): boolean => {
      if (!val || typeof val !== 'object') return false
      const vObj = val as {
        kind?: string
        fields?: Record<string, { isOptional?: string }>
        members?: unknown[]
      }
      if (vObj.kind === 'object' && vObj.fields) {
        return Object.hasOwn(vObj.fields, field) && vObj.fields[field]?.isOptional === 'optional'
      }
      if (vObj.kind === 'union' && Array.isArray(vObj.members)) {
        return vObj.members.length > 0 && vObj.members.every(m => hasOptionalFieldOnAllBranches(m, field))
      }
      return false
    }

    for (const [table, meta] of Object.entries(LEARN_TEACHING_FIELD_CLASSIFICATION)) {
      expect(meta.export, table).toBe('withheld')
      expect(hasOptionalFieldOnAllBranches(schema.tables[table as keyof typeof schema.tables].validator, meta.field), `${table}.${meta.field}`).toBe(true)
    }

    for (const table of SLICE6_TABLES) {
      expect(LEARN_TEACHING_FIELD_CLASSIFICATION[table]).toMatchObject({
        field: 'teachingExecutionRef',
        slice: 6,
        export: 'withheld',
      })
    }
    // learnPostSealSourceLinks is intentionally NOT a D1 stamped table.
    expect(hasOptionalFieldOnAllBranches(schema.tables.learnPostSealSourceLinks.validator, 'teachingExecutionRef')).toBe(false)
  })

  test('validates stamped post-seal Zod storage schemas across pending, available, and purged states', () => {
    const stamp = refFor(treatmentEpochA)
    const digest = `sha256:${'a'.repeat(64)}`
    const common = {
      userId: 'https://auth.example.com|user',
      storageVersion: 'learn-v2.measurement-storage.v1',
      postSealStorageVersion: 'learn-v2.post-seal-storage.v1',
      createdAt: BASE_NOW,
      learningVoidId: '1learningVoids',
      assessmentOpportunityId: '1learnAssessmentOpportunities',
      submissionId: '1learnResponses',
      teachingExecutionRef: stamp,
    }
    const pub = {
      policyVersion: 'learn-v2.post-seal-publication.v1',
      payloadDigest: digest,
      sourceManifestDigest: digest,
      validationDigest: digest,
      publishedAt: BASE_NOW,
    }
    expect(learnPostSealTeachingSourceStorageSchema.safeParse({
      ...common, attemptId: null, sourceDependencyCount: 0, evidenceStatus: 'available', content: { status: 'pending' },
    }).success).toBe(true)
    expect(learnPostSealTeachingSourceStorageSchema.safeParse({
      ...common, attemptId: '1masteryAttempts', sourceDependencyCount: 1, evidenceStatus: 'available',
      content: { status: 'available', payload: { feedback: { tier: 'T0', text: 'Feedback', citations: [{ sourceRef: 'src_1', label: 'Source 1' }] }, lesson: null }, publication: pub },
    }).success).toBe(true)
    expect(learnPostSealTeachingSourceStorageSchema.safeParse({
      ...common, attemptId: null, sourceDependencyCount: 0, evidenceStatus: 'evidence_unavailable',
      invalidatedAt: BASE_NOW, content: { status: 'purged', reasonCode: 'evidence_unavailable', purgedAt: BASE_NOW },
    }).success).toBe(true)
    expect(learnPostSealPracticeBindingStorageSchema.safeParse({
      ...common, responseSlotId: '1learnResponseSlots', checkCaseId: '1learnAssessmentCases', practiceCaseId: '2learnAssessmentCases',
      caseRelation: 'separate_case', reservedCase: 'no', identityPolicyVersion: 'learn-v2.case-identity.v1',
      caseValidationDigest: digest, catalogRevision: 1, sourceDependencyCount: 1, evidenceStatus: 'available',
      content: { status: 'available', payload: { tier: 'T0', prompt: 'Practice prompt' }, publication: pub },
    }).success).toBe(true)
    expect(learnPostSealHelpReceiptStorageSchema.safeParse({
      ...common, practiceBindingId: '1learnPostSealPracticeBindings', responseSlotId: '1learnResponseSlots',
      expectedRevision: 1, kind: 'hint', commandVersion: 'learn-v2.post-seal-teaching.v1',
      fingerprintVersion: 'learn-v2.practice-help-fingerprint.v1', idempotencyKeyHash: digest, requestDigest: digest,
      authorizationId: '1learnAssessmentExposures', deliveredAt: BASE_NOW, assistanceSequence: 1,
      sourceDependencyCount: 1, evidenceStatus: 'available',
      content: { status: 'available', payload: { kind: 'hint', tier: 'T0', text: 'A hint' }, publication: pub },
    }).success).toBe(true)
  })
})

describe('D1 Slice 6: post-seal stamping, cross-parent agreement, and legacy fail-closed isolation', () => {
  test('stamps all 3 Slice 6 tables end-to-end across sealed scoring, feedback publication, citations, practice opening, practice help, and practice submission', async () => {
    const f = await seedStampedPostSealFixture({
      epoch: treatmentEpochA,
      extraEpochs: [treatmentEpochB],
      pass: false,
      score: true,
    })

    // 1. Sealed treatment scoring stamped and published `learnPostSealTeachingSources`.
    const scoredSources = await f.t.run(ctx => ctx.db.query('learnPostSealTeachingSources')
      .withIndex('by_userId_and_submissionId', q => q.eq('userId', deliveryIdentity.tokenIdentifier).eq('submissionId', f.submissionId!))
      .collect())
    expect(scoredSources).toHaveLength(1)
    expect(scoredSources[0]!.content.status).toBe('available')
    expect(scoredSources[0]!.teachingExecutionRef).toEqual(f.stamp)

    // 2. Unauthenticated internal publish fails closed; owner replay with admission controls toggled OFF succeeds
    // without re-observing admission controls (committed treatment policy governs!).
    registryControl.controls = { phaseDAdmission: false, phaseDCanvasAdmission: false }
    const unauthPub = await f.t.mutation(internal.learnV2Teaching.publishTreatmentPostSealTeaching, {
      tokenIdentifier: deliveryIdentity.tokenIdentifier,
      submissionId: f.submissionId!,
    })
    expect(unauthPub).toEqual({ kind: 'unavailable' })
    const internalPub = await f.owner.mutation(internal.learnV2Teaching.publishTreatmentPostSealTeaching, {
      tokenIdentifier: deliveryIdentity.tokenIdentifier,
      submissionId: f.submissionId!,
    })
    expect(internalPub).toEqual({ kind: 'published' })

    const publishedSources = await f.t.run(ctx => ctx.db.query('learnPostSealTeachingSources')
      .withIndex('by_userId_and_submissionId', q => q.eq('userId', deliveryIdentity.tokenIdentifier).eq('submissionId', f.submissionId!))
      .collect())
    expect(publishedSources).toHaveLength(1)
    expect(publishedSources[0]!.content.status).toBe('available')
    expect(publishedSources[0]!.teachingExecutionRef).toEqual(f.stamp)

    // 3. Read post-seal teaching & citation source through versioned endpoints (even with admission controls toggled OFF!).
    const read1 = await f.owner.query(api.learnV2Teaching.getPostSealTeaching, {
      contract: CONTRACT,
      ...f.reference,
    })
    expect(read1).toMatchObject({
      status: 'ok',
      contract: CONTRACT,
      teaching: {
        status: 'available',
        feedback: { tier: 'T0' },
        lesson: { tier: 'T0' },
        practice: null,
      },
    })
    expect(JSON.stringify(read1)).not.toContain('teachingExecutionRef')
    expect(JSON.stringify(read1)).not.toContain(treatmentEpochA.epochId)
    if (read1.status !== 'ok' || read1.teaching.status !== 'available' || !read1.teaching.feedback) {
      throw new Error('Expected available post-seal feedback')
    }
    const sourceRef = read1.teaching.feedback.citations[0]!.sourceRef
    const citation = await f.owner.query(api.learnV2Teaching.getPostSealCitationSource, {
      contract: CONTRACT,
      postSealReference: f.reference,
      sourceRef,
    })
    expect(citation).toMatchObject({
      status: 'ok',
      contract: CONTRACT,
      citation: { status: 'available', evidence: { kind: 'factual', readOnly: true } },
    })

    // 4. Open practice via versioned endpoint -> stamps exposure, slot, and `learnPostSealPracticeBindings`.
    const opened = await f.owner.mutation(api.learnV2Teaching.openPostSealPractice, {
      contract: CONTRACT,
      ...f.reference,
    })
    expect(opened).toMatchObject({
      status: 'ok',
      teaching: {
        status: 'available',
        practice: { revision: 1, tier: 'T0' },
        availability: { practice: { status: 'available' }, help: { remaining: 8 } },
      },
    })
    if (opened.status !== 'ok' || opened.teaching.status !== 'available' || !opened.teaching.practice) {
      throw new Error('Expected opened practice')
    }
    const slotId = opened.teaching.practice.responseSlotId

    const [bindings, slot, deliveryExposure] = await f.t.run(async (ctx) => {
      const bindings = await ctx.db.query('learnPostSealPracticeBindings')
        .withIndex('by_userId_and_submissionId', q => q.eq('userId', deliveryIdentity.tokenIdentifier).eq('submissionId', f.submissionId!))
        .collect()
      const slot = await ctx.db.get(slotId)
      const deliveryExposure = slot ? await ctx.db.get(slot.deliveryExposureId) : null
      return [bindings, slot, deliveryExposure] as const
    })
    expect(bindings).toHaveLength(1)
    expect(bindings[0]!.teachingExecutionRef).toEqual(f.stamp)
    expect(slot?.teachingExecutionRef).toEqual(f.stamp)
    expect(deliveryExposure?.teachingExecutionRef).toEqual(f.stamp)

    // 5. Authorize post-seal practice help -> stamps `learnAssessmentExposures` and `learnPostSealHelpReceipts`.
    const helpRes = await f.owner.mutation(api.learnV2Teaching.authorizePostSealPractice, {
      contract: CONTRACT,
      ...f.reference,
      target: { responseSlotId: slotId },
      expectedRevision: 1,
      kind: 'hint',
      idempotencyKey: 'slice6_treat_hint_0001',
    })
    expect(helpRes).toMatchObject({
      status: 'ok',
      authorization: { status: 'authorized', content: { kind: 'hint', tier: 'T0' } },
    })
    if (helpRes.status !== 'ok' || helpRes.authorization.status !== 'authorized') {
      throw new Error('Expected authorized post-seal hint')
    }
    // Idempotent replay succeeds with same authorizationId.
    const helpReplay = await f.owner.mutation(api.learnV2Teaching.authorizePostSealPractice, {
      contract: CONTRACT,
      ...f.reference,
      target: { responseSlotId: slotId },
      expectedRevision: 1,
      kind: 'hint',
      idempotencyKey: 'slice6_treat_hint_0001',
    })
    expect(helpReplay).toEqual(helpRes)

    const [receipts, helpExposure] = await f.t.run(async (ctx) => {
      const receipts = await ctx.db.query('learnPostSealHelpReceipts')
        .withIndex('by_userId_and_responseSlotId_and_assistanceSequence', q =>
          q.eq('userId', deliveryIdentity.tokenIdentifier).eq('responseSlotId', slotId))
        .collect()
      const exp = receipts[0] ? await ctx.db.get(receipts[0].authorizationId) : null
      return [receipts, exp] as const
    })
    expect(receipts).toHaveLength(1)
    expect(receipts[0]!.teachingExecutionRef).toEqual(f.stamp)
    expect(helpExposure?.teachingExecutionRef).toEqual(f.stamp)

    // 6. Legacy endpoints MUST fail closed on EVERY stamped post-seal/assistance target BEFORE any write or replay!
    await expect(f.owner.query(api.learnV2Assessments.getPostSealTeaching, f.reference)).rejects.toThrow('Learn access denied')
    expect(await f.owner.query(api.learnV2PostSealTeaching.getPostSealCitationSource, {
      postSealReference: f.reference,
      sourceRef,
    })).toEqual({ version: LEARN_V2_POST_SEAL_TEACHING_VERSION, status: 'unavailable', reasonCode: 'unavailable' })
    await expect(f.owner.mutation(api.learnV2PostSealTeaching.publishFeedback, f.reference)).rejects.toThrow('Learn access denied')
    await expect(f.owner.mutation(api.learnV2PostSealTeaching.openPractice, f.reference)).rejects.toThrow('Learn access denied')
    await expect(f.owner.mutation(api.learnV2Assistance.authorizePracticeAssistance, {
      ...f.reference,
      target: { responseSlotId: slotId },
      expectedRevision: 1,
      kind: 'hint',
      idempotencyKey: 'slice6_treat_hint_0001',
    })).rejects.toThrow('Learn access denied')
    await expect(f.owner.mutation(api.learnV2Assistance.authorizeAssistance, {
      version: LEARN_V2_PUBLIC_API_VERSION,
      assessmentOpportunityId: f.opportunity._id,
      kind: 'hint',
      idempotencyKey: 'slice6_legacy_assist_0001',
    })).rejects.toThrow('Learn access denied')
    await expect(f.owner.mutation(api.learnV2Responses.acceptResponse, {
      version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
      idempotencyKey: 'slice6_legacy_practice_resp_0001',
      response: {
        target: { responseSlotId: slotId },
        expectedRevision: 1,
        payload: { kind: 'text', text: 'Legacy attempt on treatment slot.' },
      },
    })).rejects.toThrow('Learn access denied')

    // 7. Treatment learner submits post-seal practice response via `learnV2Teaching:acceptResponse`!
    const practiceAccepted = await f.owner.mutation(api.learnV2Teaching.acceptResponse, {
      contract: CONTRACT,
      submission: {
        version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
        idempotencyKey: 'slice6_treat_practice_resp_0001',
        response: {
          target: { responseSlotId: slotId },
          expectedRevision: 1,
          payload: { kind: 'text', text: 'Treatment practice response after hint.' },
        },
      },
    })
    expect(practiceAccepted).toMatchObject({ status: 'ok', receipt: { kind: 'accepted', phase: 'accepted' } })
    if (practiceAccepted.status !== 'ok' || practiceAccepted.receipt.kind !== 'accepted') {
      throw new Error('Expected treatment practice acceptance')
    }
    const practiceSubmissionId = practiceAccepted.receipt.submissionId
    const practiceResponse = await f.t.run(ctx => ctx.db.get(practiceSubmissionId))
    expect(practiceResponse?.teachingExecutionRef).toEqual(f.stamp)
    expect(practiceResponse?.assistanceSnapshot.state).toBe('assisted')

    // 8. Treatment `authorizeAssistance` succeeds on sealed stamped opportunity, refuses unscoped call.
    const sealedAssist = await f.owner.mutation(api.learnV2Teaching.authorizeAssistance, {
      contract: CONTRACT,
      version: LEARN_V2_PUBLIC_API_VERSION,
      assessmentOpportunityId: f.opportunity._id,
      kind: 'hint',
      idempotencyKey: 'slice6_treat_sealed_assist_0001',
    })
    expect(sealedAssist).toMatchObject({
      status: 'ok',
      authorization: { status: 'authorized', assessmentOpportunityId: f.opportunity._id },
    })
    const unscopedAssist = await f.owner.mutation(api.learnV2Teaching.authorizeAssistance, {
      contract: CONTRACT,
      version: LEARN_V2_PUBLIC_API_VERSION,
      kind: 'hint',
      idempotencyKey: 'slice6_treat_unscoped_assist_0001',
    })
    expect(unscopedAssist).toEqual({ status: 'unavailable' })

    // 9. Cross-parent mismatch on `learnPostSealHelpReceipts` or `learnPostSealPracticeBindings` fails closed!
    await f.t.run(async (ctx) => {
      await ctx.db.patch(bindings[0]!._id, { teachingExecutionRef: refFor(treatmentEpochB) })
    })
    const mismatchedRead = await f.owner.query(api.learnV2Teaching.getPostSealTeaching, {
      contract: CONTRACT,
      ...f.reference,
    })
    expect(mismatchedRead).toEqual({ status: 'unavailable' })
  })

  test('preserves Slice 5 open-check disclosure invariant on D-stamped checks across Convex assistance and Nitro guards', async () => {
    const f = await seedStampedPostSealFixture({
      epoch: treatmentEpochA,
      openCheck: true,
    })

    // Open D-stamped check MUST remain visible to `hasOpenLearnHelp` and `collectNonLedgerOpenChecks`!
    const disclosureVisible = await f.t.run(async (ctx) => {
      const hasOpen = await hasOpenLearnHelp(ctx, deliveryIdentity.tokenIdentifier)
      const nonLedger = await collectNonLedgerOpenChecks(ctx, deliveryIdentity.tokenIdentifier, BASE_NOW, null, 'ordinary')
      return { hasOpen, openIds: nonLedger.open.map(r => r._id) }
    })
    expect(disclosureVisible.hasOpen).toBe(true)
    expect(disclosureVisible.openIds).toContain(f.opportunity._id)

    const folderId = (await f.t.run(ctx => ctx.db.get(f.graph.learningVoidId)))!.folderId!

    // Legacy `admitHelp` / `deliverHelp` targeting the owning folder MUST deny with `test_open` (never bypass!)
    // AND stamp the denial exposure with the check's `teachingExecutionRef`.
    const folderAdmit = await f.owner.mutation(api.learnV2Assistance.admitHelp, {
      version: LEARN_HELP_ADMISSION_VERSION,
      kind: 'chat',
      scope: { references: [{ kind: 'folder', id: folderId }] },
      idempotencyKey: 'slice6_open_disclosure_folder_01',
    })
    expect(folderAdmit).toEqual({
      version: LEARN_HELP_ADMISSION_VERSION,
      status: 'denied',
      reasonCode: 'test_open',
    })
    const denialExposures = await f.t.run(ctx => ctx.db.query('learnAssessmentExposures')
      .withIndex('by_userId_and_assessmentOpportunityId_and_status', q =>
        q.eq('userId', deliveryIdentity.tokenIdentifier).eq('assessmentOpportunityId', f.opportunity._id).eq('status', 'requested_denied'))
      .collect())
    expect(denialExposures.length).toBeGreaterThanOrEqual(1)
    expect(denialExposures[0]!.teachingExecutionRef).toEqual(f.stamp)

    // Unscoped legacy chat (`scope: null`) MUST deny with `disclosure_unknown` while D-stamped check is open!
    const unscopedAdmit = await f.owner.mutation(api.learnV2Assistance.admitHelp, {
      version: LEARN_HELP_ADMISSION_VERSION,
      kind: 'chat',
      scope: null,
      idempotencyKey: 'slice6_open_disclosure_null_01',
    })
    expect(unscopedAdmit).toEqual({
      version: LEARN_HELP_ADMISSION_VERSION,
      status: 'denied',
      reasonCode: 'disclosure_unknown',
    })

    // Versioned `learnV2Teaching:admitHelp` also denies with `test_open` while the D-stamped check is open!
    const treatHelpOpen = await f.owner.mutation(api.learnV2Teaching.admitHelp, {
      contract: CONTRACT,
      version: LEARN_HELP_ADMISSION_VERSION,
      kind: 'chat',
      scope: { references: [{ kind: 'learning_void', id: f.graph.learningVoidId }] },
      idempotencyKey: 'slice6_treat_admit_open_01',
    })
    expect(treatHelpOpen).toEqual({
      status: 'ok',
      contract: CONTRACT,
      admission: { version: LEARN_HELP_ADMISSION_VERSION, status: 'denied', reasonCode: 'test_open' },
    })

    // Close the open check -> now legacy `admitHelp` directly targeting the stamped void
    // MUST STILL fail closed (`unavailable`) with BOTH `responses: true` and `responses: false`,
    // while versioned `learnV2Teaching:admitHelp` succeeds!
    await f.t.run(ctx => ctx.db.patch(f.opportunity._id, { phase: 'cancelled', revision: f.opportunity.revision + 1 }))
    const legacyDirectVoid = await f.owner.mutation(api.learnV2Assistance.admitHelp, {
      version: LEARN_HELP_ADMISSION_VERSION,
      kind: 'chat',
      scope: { references: [{ kind: 'learning_void', id: f.graph.learningVoidId }] },
      idempotencyKey: 'slice6_legacy_direct_void_01',
    })
    expect(legacyDirectVoid).toEqual({
      version: LEARN_HELP_ADMISSION_VERSION,
      status: 'denied',
      reasonCode: 'unavailable',
    })
    setMeasurementCaps({ delivery: true, responses: false, enrollment: true, scoring: true, dueWork: true })
    const legacyDirectVoidResponsesOff = await f.owner.mutation(api.learnV2Assistance.admitHelp, {
      version: LEARN_HELP_ADMISSION_VERSION,
      kind: 'chat',
      scope: { references: [{ kind: 'learning_void', id: f.graph.learningVoidId }] },
      idempotencyKey: 'slice6_legacy_direct_void_02',
    })
    expect(legacyDirectVoidResponsesOff).toEqual({
      version: LEARN_HELP_ADMISSION_VERSION,
      status: 'denied',
      reasonCode: 'unavailable',
    })
    setMeasurementCaps({ delivery: true, responses: true, enrollment: true, scoring: true, dueWork: true })

    const treatDirectVoid = await f.owner.mutation(api.learnV2Teaching.admitHelp, {
      contract: CONTRACT,
      version: LEARN_HELP_ADMISSION_VERSION,
      kind: 'chat',
      scope: { references: [{ kind: 'learning_void', id: f.graph.learningVoidId }] },
      idempotencyKey: 'slice6_treat_direct_void_01',
    })
    expect(treatDirectVoid).toEqual({
      status: 'ok',
      contract: CONTRACT,
      admission: { version: LEARN_HELP_ADMISSION_VERSION, status: 'ordinary' },
    })
  })

  test('Stage B symmetry: legacy assessments and mastery failure never corrupt stamped opportunities or activities', async () => {
    const f = await seedStampedPostSealFixture({
      epoch: treatmentEpochA,
      openCheck: true,
    })

    // 1. Legacy `grantAssessmentDelivery` / `getAssessmentDelivery` on a stamped opportunity MUST refuse
    //    without writing `pilotSurfaceLostAt` or queueing delivery interruptions.
    setMeasurementCaps({ delivery: false, responses: false, enrollment: false, scoring: false, dueWork: false })
    await expect(f.owner.mutation(api.learnV2Assessments.grantAssessmentDelivery, {
      version: LEARN_V2_PUBLIC_API_VERSION,
      assessmentOpportunityId: f.opportunity._id,
      expectedRevision: f.opportunity.revision,
      idempotencyKey: 'slice6_sym_grant_01',
    })).rejects.toThrow('Learn access denied')
    const oppAfter = await f.t.run(ctx => ctx.db.get(f.opportunity._id))
    expect(oppAfter?.pilotSurfaceLostAt).toBeUndefined()

    // 2. Legacy `finishMasteryScoringFailure` MUST NOT write `learnActivityEvents` when activity/thread carry a mismatched stamp!
    const { jobId, threadId } = await f.t.run(async (ctx) => {
      const threadId = await ctx.db.insert('learningThreads', {
        userId: deliveryIdentity.tokenIdentifier,
        authorityKind: 'standalone',
        originalNeed: 'Symmetry test',
        outcome: 'Symmetry test',
        outcomeProvenance: 'need_fallback',
        intent: 'understand',
        availableTime: '15',
        sourceScope: { kind: 'none' },
        evidenceState: 'none',
        lifecycle: 'active',
        revision: 1,
        teachingExecutionRef: f.stamp,
        createdAt: BASE_NOW,
        updatedAt: BASE_NOW,
      })
      const activityId = await ctx.db.insert('learningThreadActivities', {
        userId: deliveryIdentity.tokenIdentifier,
        threadId,
        activityId: 'slice6-sym-act',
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
        purpose: 'Symmetry check',
        reasonCode: 'standalone_diagnostic',
        primitivePlan: [],
        requiredAction: { kind: 'continue', label: 'Continue' },
        evaluationContract: { version: 'learn-adaptive.evaluation.v1', kind: 'acknowledgement', responseFormat: 'none', passingScorePercent: null },
        fallback: { version: 'learn-adaptive.text-card-fallback.v1', kind: 'text_card', testId: 'learn-activity-fallback', title: 'Fb', body: '', primaryAction: { type: 'continue_safe', label: 'Continue' } },
        accessibilityMetadata: { heading: 'H', instructions: 'I', focusTargetTestId: 'fb', liveRegionMode: 'polite' },
        learningVoidId: null,
        blueprintRevisionId: null,
        sessionContentId: null,
        evidenceReferences: [],
        generationInputs: { sessionContentRevision: null, sessionContentInputDigest: null, generatorVersion: null },
        decisionInputs: { intentRevision: 1, routerVersion: 'learn-adaptive.preparing-diagnostic.v1', availableTime: '15', sourceState: 'none', sourceInputs: [], priorActivityId: null, priorAttemptId: null, priorOutcome: null, assistance: 'none', confidence: null },
        replacesActivityId: null,
        canonicalInputSnapshot: '{}',
        inputDigest: `sha256:${'b'.repeat(64)}`,
        teachingExecutionRef: f.stamp,
        createdAt: BASE_NOW,
        updatedAt: BASE_NOW,
      })
      // Unstamped legacy job pointing to a stamped thread/activity -> must NOT emit provider_failure activity event!
      const jobId = await ctx.db.insert('learnJobs', {
        userId: deliveryIdentity.tokenIdentifier,
        learningVoidId: f.graph.learningVoidId,
        blueprintRevisionId: f.graph.blueprintRevisionId,
        type: 'mastery_scoring',
        status: 'running',
        revision: 1,
        leaseToken: 'sym-lease-01',
        leaseExpiresAt: BASE_NOW + 60_000,
        idempotencyKey: 'slice6-sym-job',
        attempts: 1,
        adaptiveThreadId: threadId,
        adaptiveActivityId: activityId,
        createdAt: BASE_NOW,
        updatedAt: BASE_NOW,
      })
      return { jobId, threadId }
    })
    await f.t.mutation(internal.learnV2Mastery.finishMasteryScoringFailure, {
      tokenIdentifier: deliveryIdentity.tokenIdentifier,
      jobId,
      leaseToken: 'sym-lease-01',
      outcome: 'definitive_failure',
    })
    const events = await f.t.run(ctx => ctx.db.query('learnActivityEvents')
      .withIndex('by_userId_and_threadId_and_occurredAt', q => q.eq('userId', deliveryIdentity.tokenIdentifier).eq('threadId', threadId))
      .collect())
    expect(events).toEqual([])
  })
})

describe('D1 Slice 6: retention purge, void/account deletion, export withholding, and #617 report grant isolation', () => {
  test('cleanly purges stamped post-seal rows on source revocation, deletes via void retention, and withholds all 26 D1 fields in direct export', async () => {
    const f = await seedStampedPostSealFixture({
      epoch: treatmentEpochA,
      pass: false,
      score: true,
    })

    // Publish feedback, open practice, and authorize hint so ALL 3 Slice 6 tables have live stamped rows.
    const opened = await f.owner.mutation(api.learnV2Teaching.openPostSealPractice, {
      contract: CONTRACT,
      ...f.reference,
    })
    if (opened.status !== 'ok' || opened.teaching.status !== 'available' || !opened.teaching.practice) {
      throw new Error('Expected practice')
    }
    const slotId = opened.teaching.practice.responseSlotId
    await f.owner.mutation(api.learnV2Teaching.authorizePostSealPractice, {
      contract: CONTRACT,
      ...f.reference,
      target: { responseSlotId: slotId },
      expectedRevision: 1,
      kind: 'hint',
      idempotencyKey: 'slice6_retention_hint_01',
    })

    // 1. Direct personal export MUST withhold `learnTeachingMembership` and `teachingExecutionRef` across all 3 Slice 6 tables + user + measurement tables.
    const authId = await authorizeExport(f.owner)
    const meta = await f.owner.query(api.dataExport.getExportMetadata, {})
    expect(JSON.stringify(meta)).not.toContain('learnTeachingMembership')
    expect(JSON.stringify(meta)).not.toContain(treatmentEpochA.epochId)

    for (const collection of [
      'learnPostSealTeachingSources',
      'learnPostSealPracticeBindings',
      'learnPostSealHelpReceipts',
      'learnAssessmentOpportunities',
      'learnAssessmentExposures',
      'learnResponseSlots',
      'learnResponses',
      'learnScoringExecutions',
      'masteryAttempts',
      'learningVoids',
      'learnBlueprintRevisions',
      'studyPlans',
      'studyPlanRevisions',
      'studySessions',
      'sessionContent',
      'learnJobs',
    ] as const) {
      const page = await f.owner.query(api.dataExport.getUserDataPage, {
        collection,
        paginationOpts: { cursor: null, numItems: 8 },
        authorizationId: authId,
      })
      const text = JSON.stringify(page)
      expect(text, `${collection} must withhold teachingExecutionRef`).not.toContain('teachingExecutionRef')
      expect(text, `${collection} must withhold epochId`).not.toContain(treatmentEpochA.epochId)
      expect(text, `${collection} must withhold digest`).not.toContain(treatmentEpochA.digest)
    }

    // 2. Source revocation (`purgePostSealSourceLink`) cleanly purges ALL 3 stamped post-seal tables without schema errors!
    const linkIds = await f.t.run(ctx => ctx.db.query('learnPostSealSourceLinks')
      .withIndex('by_userId', q => q.eq('userId', deliveryIdentity.tokenIdentifier))
      .collect()
      .then(rows => rows.map(r => r._id)))
    expect(linkIds.length).toBeGreaterThan(0)
    await f.t.run(async (ctx) => {
      for (const id of linkIds) await purgePostSealSourceLink(ctx, deliveryIdentity.tokenIdentifier, id)
    })
    const purgedState = await f.t.run(async (ctx) => ({
      sources: await ctx.db.query('learnPostSealTeachingSources').withIndex('by_userId', q => q.eq('userId', deliveryIdentity.tokenIdentifier)).collect(),
      bindings: await ctx.db.query('learnPostSealPracticeBindings').withIndex('by_userId', q => q.eq('userId', deliveryIdentity.tokenIdentifier)).collect(),
      receipts: await ctx.db.query('learnPostSealHelpReceipts').withIndex('by_userId', q => q.eq('userId', deliveryIdentity.tokenIdentifier)).collect(),
    }))
    expect(purgedState.sources.every(r => r.content.status === 'purged' && r.evidenceStatus === 'evidence_unavailable')).toBe(true)
    expect(purgedState.bindings.every(r => r.content.status === 'purged' && r.evidenceStatus === 'evidence_unavailable')).toBe(true)
    expect(purgedState.receipts.every(r => r.content.status === 'purged' && r.evidenceStatus === 'evidence_unavailable')).toBe(true)
    // Subsequent treatment read fails closed (`evidence_unavailable`) after purge.
    const afterPurge = await f.owner.query(api.learnV2Teaching.getPostSealTeaching, {
      contract: CONTRACT,
      ...f.reference,
    })
    expect(afterPurge).toEqual({
      status: 'ok',
      contract: CONTRACT,
      teaching: { version: LEARN_V2_POST_SEAL_TEACHING_VERSION, status: 'unavailable', reasonCode: 'evidence_unavailable' },
    })

    // 3. Measurement void deletion (`deleteMeasurementVoidBatch`) deletes all stamped post-seal rows with zero orphans!
    let hasMore = true
    for (let step = 0; step < 32 && hasMore; step++) {
      hasMore = await f.t.run(ctx => deleteMeasurementVoidBatch(ctx, deliveryIdentity.tokenIdentifier, f.graph.learningVoidId))
    }
    expect(hasMore).toBe(false)
    const remaining = await f.t.run(async (ctx) => ({
      sources: (await ctx.db.query('learnPostSealTeachingSources').withIndex('by_userId', q => q.eq('userId', deliveryIdentity.tokenIdentifier)).collect()).length,
      bindings: (await ctx.db.query('learnPostSealPracticeBindings').withIndex('by_userId', q => q.eq('userId', deliveryIdentity.tokenIdentifier)).collect()).length,
      receipts: (await ctx.db.query('learnPostSealHelpReceipts').withIndex('by_userId', q => q.eq('userId', deliveryIdentity.tokenIdentifier)).collect()).length,
      links: (await ctx.db.query('learnPostSealSourceLinks').withIndex('by_userId', q => q.eq('userId', deliveryIdentity.tokenIdentifier)).collect()).length,
    }))
    expect(remaining).toEqual({ sources: 0, bindings: 0, receipts: 0, links: 0 })
  })

  test('enforces #617 report grant isolation across live, revoked, and absent grants alongside active D1 treatment epochs', async () => {
    enableEpochs([treatmentEpochA, baselineEpoch], { phaseDAdmission: true, phaseDCanvasAdmission: true })
    setMeasurementCaps({ delivery: true, responses: true, enrollment: true, scoring: true, reports: true })
    const t = convexTest(schema, modules)

    const liveViewerId = { tokenIdentifier: 'https://reports.example|live-viewer', name: 'Live Viewer' }
    const revokedViewerId = { tokenIdentifier: 'https://reports.example|revoked-viewer', name: 'Revoked Viewer' }
    const absentViewerId = { tokenIdentifier: 'https://reports.example|absent-viewer', name: 'Absent Viewer' }
    const liveViewer = t.withIdentity(liveViewerId)
    const revokedViewer = t.withIdentity(revokedViewerId)
    const absentViewer = t.withIdentity(absentViewerId)

    for (const actor of [liveViewer, revokedViewer, absentViewer]) {
      await actor.mutation(api.users.upsertUser, {})
    }
    // Bind the absent and revoked viewers to D1 treatment membership to prove D1 membership NEVER confers #617 report access!
    await t.run(async (ctx) => {
      for (const tokenIdentifier of [revokedViewerId.tokenIdentifier, absentViewerId.tokenIdentifier]) {
        const user = (await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', tokenIdentifier)).unique())!
        await ctx.db.patch(user._id, {
          learnTeachingMembership: {
            version: LEARN_TEACHING_MEMBERSHIP_VERSION,
            arm: 'treatment',
            epochId: treatmentEpochA.epochId,
            digest: treatmentEpochA.digest,
            boundAt: BASE_NOW,
          },
        })
      }
    })

    const frozenAt = BASE_NOW - 10 * 86_400_000
    const approvalCommon = {
      principalBindingVersion: 'learn-v2.report-principal.v1',
      grantVersion: 'learn-v2.report-grant.v1',
      cohortVersion: 'cohort.v1',
      epoch: 'baseline-report-epoch.v1',
      protocolVersion: 'learn-v2.protocol.v1',
      baselineSha: 'a'.repeat(40),
      frozenAt,
      owners: [liveViewerId.tokenIdentifier],
      replacementPolicy: { kind: 'secondary_only' as const },
    }
    LEARN_REPORT_APPROVALS.push(
      { ...approvalCommon, tokenIdentifier: liveViewerId.tokenIdentifier },
      { ...approvalCommon, tokenIdentifier: revokedViewerId.tokenIdentifier },
    )

    const { liveGrantId, revokedGrantId } = await t.run(async (ctx) => {
      const liveGrantId = await ctx.db.insert('learnMeasurementReportViewerGrants', {
        userId: liveViewerId.tokenIdentifier,
        storageVersion: 'learn-v2.measurement-storage.v1',
        createdAt: BASE_NOW - 1000,
        cohortVersion: approvalCommon.cohortVersion,
        epoch: approvalCommon.epoch,
        principalBindingVersion: approvalCommon.principalBindingVersion,
        grantVersion: approvalCommon.grantVersion,
        status: 'active',
        grantedAt: BASE_NOW - 1000,
        expiresAt: BASE_NOW + 86_400_000,
      })
      const revokedGrantId = await ctx.db.insert('learnMeasurementReportViewerGrants', {
        userId: revokedViewerId.tokenIdentifier,
        storageVersion: 'learn-v2.measurement-storage.v1',
        createdAt: BASE_NOW - 1000,
        cohortVersion: approvalCommon.cohortVersion,
        epoch: approvalCommon.epoch,
        principalBindingVersion: approvalCommon.principalBindingVersion,
        grantVersion: approvalCommon.grantVersion,
        status: 'revoked',
        grantedAt: BASE_NOW - 1000,
        expiresAt: BASE_NOW + 86_400_000,
        revokedAt: BASE_NOW - 100,
      })
      return { liveGrantId, revokedGrantId }
    })

    // 1. Live grant discovers scope & views dashboard cleanly, but CANNOT access D1 treatment endpoints!
    const liveView = await liveViewer.mutation(api.learnV2MeasurementReports.readReportView, {
      version: LEARN_V2_MEASUREMENT_REPORT_VERSION,
    })
    expect(liveView).toMatchObject({ status: 'ready', grant: { viewerGrantId: liveGrantId } })
    const liveFolderId = await liveViewer.mutation(api.folders.createFolder, { name: 'Report Viewer Folder' })
    const liveAttemptD = await liveViewer.mutation(api.learnV2Teaching.createLearningVoid, {
      contract: CONTRACT,
      folderId: liveFolderId,
      title: 'Unauthorized D Void',
      idempotencyKey: 'slice6_report_viewer_d_01',
    })
    expect(liveAttemptD).toEqual({ status: 'unavailable' })

    // 2. Revoked grant (even with active D1 treatment membership) gets `no_grant` on readReportView and fails closed on requestReport!
    const revokedView = await revokedViewer.mutation(api.learnV2MeasurementReports.readReportView, {
      version: LEARN_V2_MEASUREMENT_REPORT_VERSION,
    })
    expect(revokedView).toMatchObject({ status: 'no_grant' })
    await expect(revokedViewer.mutation(api.learnV2MeasurementReports.requestReport, {
      version: LEARN_V2_MEASUREMENT_REPORT_QUERY_VERSION,
      viewerGrantId: revokedGrantId,
      idempotencyKey: 'slice6_revoked_req_01',
      enrollmentStartAt: frozenAt,
      enrollmentEndAt: BASE_NOW - 86_400_000,
      cutoff: BASE_NOW,
    })).rejects.toThrow('Learn access denied')

    // 3. Absent grant (even with active D1 treatment membership) gets `no_grant` and fails closed on cross-owner liveGrantId!
    const absentView = await absentViewer.mutation(api.learnV2MeasurementReports.readReportView, {
      version: LEARN_V2_MEASUREMENT_REPORT_VERSION,
    })
    expect(absentView).toMatchObject({ status: 'no_grant' })
    await expect(absentViewer.mutation(api.learnV2MeasurementReports.requestReport, {
      version: LEARN_V2_MEASUREMENT_REPORT_QUERY_VERSION,
      viewerGrantId: liveGrantId,
      idempotencyKey: 'slice6_absent_req_01',
      enrollmentStartAt: frozenAt,
      enrollmentEndAt: BASE_NOW - 86_400_000,
      cutoff: BASE_NOW,
    })).rejects.toThrow('Learn access denied')
  })

  test('cleanly deletes stamped Slice 6 post-seal rows during full account deletion', async () => {
    const f = await seedStampedPostSealFixture({
      epoch: treatmentEpochA,
      pass: false,
      score: true,
    })
    const opened = await f.owner.mutation(api.learnV2Teaching.openPostSealPractice, {
      contract: CONTRACT,
      ...f.reference,
    })
    if (opened.status !== 'ok' || opened.teaching.status !== 'available' || !opened.teaching.practice) {
      throw new Error('Expected practice')
    }
    await f.owner.mutation(api.learnV2Teaching.authorizePostSealPractice, {
      contract: CONTRACT,
      ...f.reference,
      target: { responseSlotId: opened.teaching.practice.responseSlotId },
      expectedRevision: 1,
      kind: 'hint',
      idempotencyKey: 'slice6_acct_del_hint_01',
    })

    // Run `purgeAccess` (access revocation) + verify all 3 Slice 6 tables transition cleanly to purged.
    await f.t.mutation(internal.learnV2PostSealTeaching.purgeAccess, {
      userId: deliveryIdentity.tokenIdentifier,
      table: 0,
      cursor: null,
    })
    await f.t.finishAllScheduledFunctions(vi.runAllTimers)

    const afterPurgeAccess = await f.t.run(async (ctx) => ({
      sources: await ctx.db.query('learnPostSealTeachingSources').withIndex('by_userId', q => q.eq('userId', deliveryIdentity.tokenIdentifier)).collect(),
      bindings: await ctx.db.query('learnPostSealPracticeBindings').withIndex('by_userId', q => q.eq('userId', deliveryIdentity.tokenIdentifier)).collect(),
      receipts: await ctx.db.query('learnPostSealHelpReceipts').withIndex('by_userId', q => q.eq('userId', deliveryIdentity.tokenIdentifier)).collect(),
    }))
    expect(afterPurgeAccess.sources.every(r => r.content.status === 'purged')).toBe(true)
    expect(afterPurgeAccess.bindings.every(r => r.content.status === 'purged')).toBe(true)
    expect(afterPurgeAccess.receipts.every(r => r.content.status === 'purged')).toBe(true)

    // Execute account deletion and confirm zero orphaned rows across all 3 Slice 6 tables.
    await f.t.mutation(internal.accountDeletion.deleteAccountCascade, {
      userId: deliveryIdentity.tokenIdentifier,
    })
    let deletionDone = false
    for (let step = 0; step < 250; step += 1) {
      const state = await f.t.query(internal.accountDeletion.getDeletionTombstone, {
        userId: deliveryIdentity.tokenIdentifier,
      })
      if (!state || state.phase === 'waitingExternal' || state.phase === 'complete') {
        deletionDone = true
        break
      }
      await f.t.mutation(internal.accountDeletion.runDeletionBatch, {
        userId: deliveryIdentity.tokenIdentifier,
      })
    }
    expect(deletionDone).toBe(true)

    const afterDeletion = await f.t.run(async (ctx) => ({
      sources: (await ctx.db.query('learnPostSealTeachingSources').withIndex('by_userId', q => q.eq('userId', deliveryIdentity.tokenIdentifier)).collect()).length,
      bindings: (await ctx.db.query('learnPostSealPracticeBindings').withIndex('by_userId', q => q.eq('userId', deliveryIdentity.tokenIdentifier)).collect()).length,
      receipts: (await ctx.db.query('learnPostSealHelpReceipts').withIndex('by_userId', q => q.eq('userId', deliveryIdentity.tokenIdentifier)).collect()).length,
      links: (await ctx.db.query('learnPostSealSourceLinks').withIndex('by_userId', q => q.eq('userId', deliveryIdentity.tokenIdentifier)).collect()).length,
      hashCheck: await privacyDigest('slice6-account-deletion-verified'),
    }))
    expect(afterDeletion.sources).toBe(0)
    expect(afterDeletion.bindings).toBe(0)
    expect(afterDeletion.receipts).toBe(0)
    expect(afterDeletion.links).toBe(0)
    expect(afterDeletion.hashCheck).toMatch(/^sha256:[0-9a-f]{64}$/)
  })
})

describe('D1 Slice 6 Stage A Round 1 regression guards (P1 #1-#2, P2 #4-#6)', () => {
  test('P1 #1: blocks multi-anchor cross-epoch mixing and prevents single-anchor cross-epoch open-check and intervening-learning contamination', async () => {
    const f = await seedStampedPostSealFixture({
      epoch: treatmentEpochB,
      openCheck: true,
      extraEpochs: [treatmentEpochA],
    })
    const stampA = refFor(treatmentEpochA)
    const stampB = refFor(treatmentEpochB)
    const folderId = (await f.t.run(ctx => ctx.db.get(f.graph.learningVoidId)))!.folderId!

    // Convert epochB's open check into a non-test-only open check (`independent_application` in `test_open`)
    // and add a second void stamped with epochA sharing the exact same folder.
    const voidAId = await f.t.run(async (ctx) => {
      await ctx.db.patch(f.opportunity._id, {
        purpose: { kind: 'independent_application' },
        phase: 'test_open',
        revision: f.opportunity.revision + 1,
      })
      return await ctx.db.insert('learningVoids', {
        userId: deliveryIdentity.tokenIdentifier,
        folderId,
        title: 'Epoch A Void Sharing Folder',
        status: 'active',
        revision: 1,
        teachingExecutionRef: stampA,
        createdAt: BASE_NOW,
        updatedAt: BASE_NOW,
      })
    })

    // 1a. Multi-anchor mixing (epochA + epochB in one call) MUST fail closed on both admitHelp and deliverHelp.
    const mixedAdmit = await f.owner.mutation(api.learnV2Teaching.admitHelp, {
      contract: CONTRACT,
      version: LEARN_HELP_ADMISSION_VERSION,
      kind: 'chat',
      scope: {
        references: [
          { kind: 'learning_void', id: voidAId },
          { kind: 'learning_void', id: f.graph.learningVoidId },
        ],
      },
      idempotencyKey: 'slice6_r1_mixed_anchors_admit_01',
    })
    expect(mixedAdmit).toEqual({ status: 'unavailable' })

    const mixedDeliver = await f.owner.mutation(api.learnV2Teaching.deliverHelp, {
      contract: CONTRACT,
      version: LEARN_HELP_ADMISSION_VERSION,
      kind: 'chat',
      scope: {
        references: [
          { kind: 'learning_void', id: voidAId },
          { kind: 'learning_void', id: f.graph.learningVoidId },
        ],
      },
      idempotencyKey: 'slice6_r1_mixed_anchors_deliver_01',
    })
    expect(mixedDeliver).toEqual({ status: 'unavailable' })

    // 1b. Single-anchor epochA deliverHelp overlapping epochB's open non-test-only check via shared folder
    // MUST deny with `unavailable` and MUST NOT grant teaching exposure or mutate epochB's session.
    const sessionBefore = (await f.t.run(ctx => getLearnSession(ctx, f.graph.studySessionId)))!
    const crossDeliverOpen = await f.owner.mutation(api.learnV2Teaching.deliverHelp, {
      contract: CONTRACT,
      version: LEARN_HELP_ADMISSION_VERSION,
      kind: 'chat',
      scope: { references: [{ kind: 'learning_void', id: voidAId }] },
      idempotencyKey: 'slice6_r1_single_anchor_open_01',
    })
    expect(crossDeliverOpen).toEqual({
      status: 'ok',
      contract: CONTRACT,
      admission: { version: LEARN_HELP_ADMISSION_VERSION, status: 'denied', reasonCode: 'unavailable' },
    })
    const afterOpenCheck = await f.t.run(async (ctx) => {
      const granted = await ctx.db.query('learnAssessmentExposures')
        .withIndex('by_userId_and_assessmentOpportunityId_and_status', q =>
          q.eq('userId', deliveryIdentity.tokenIdentifier).eq('assessmentOpportunityId', f.opportunity._id).eq('status', 'granted'))
        .collect()
      const requestedDenied = await ctx.db.query('learnAssessmentExposures')
        .withIndex('by_userId_and_assessmentOpportunityId_and_status', q =>
          q.eq('userId', deliveryIdentity.tokenIdentifier).eq('assessmentOpportunityId', f.opportunity._id).eq('status', 'requested_denied'))
        .collect()
      const session = (await getLearnSession(ctx, f.graph.studySessionId))!
      return {
        teachingGrantedCount: granted.filter(row => row.purpose === 'teaching').length,
        requestedDeniedCount: requestedDenied.length,
        session,
      }
    })
    expect(afterOpenCheck.teachingGrantedCount).toBe(0)
    expect(afterOpenCheck.requestedDeniedCount).toBe(0)
    expect(afterOpenCheck.session.assistanceRevision).toBe(sessionBefore.assistanceRevision)
    expect(afterOpenCheck.session.substantiveHintUsedAt).toBe(sessionBefore.substantiveHintUsedAt)

    // R2 P2 #1: legacy admitHelp directly targeting stamped voidA while non-test-only stamped oppB is open
    // MUST deny with `unavailable` and MUST NOT insert cross-cohort `requested_denied` exposures on oppB.
    const legacyCrossDenied = await f.owner.mutation(api.learnV2Assistance.admitHelp, {
      version: LEARN_HELP_ADMISSION_VERSION,
      kind: 'chat',
      scope: { references: [{ kind: 'learning_void', id: voidAId }] },
      idempotencyKey: 'slice6_r2_legacy_nontest_denied_01',
    })
    expect(legacyCrossDenied).toEqual({
      version: LEARN_HELP_ADMISSION_VERSION,
      status: 'denied',
      reasonCode: 'unavailable',
    })
    const deniedAfterLegacy = await f.t.run(ctx => ctx.db.query('learnAssessmentExposures')
      .withIndex('by_userId_and_assessmentOpportunityId_and_status', q =>
        q.eq('userId', deliveryIdentity.tokenIdentifier).eq('assessmentOpportunityId', f.opportunity._id).eq('status', 'requested_denied'))
      .collect())
    expect(deniedAfterLegacy).toHaveLength(0)

    // 1c. Single-anchor epochA deliverHelp overlapping epochB's future unopened check via shared folder
    // MUST NOT insert an epochB intervening-learning exposure.
    await f.t.run(async (ctx) => {
      await ctx.db.patch(f.opportunity._id, {
        phase: 'ready',
        openAt: BASE_NOW + 3_600_000,
        closeAt: BASE_NOW + 7_200_000,
        revision: f.opportunity.revision + 2,
      })
    })
    const crossDeliverFuture = await f.owner.mutation(api.learnV2Teaching.deliverHelp, {
      contract: CONTRACT,
      version: LEARN_HELP_ADMISSION_VERSION,
      kind: 'chat',
      scope: { references: [{ kind: 'learning_void', id: voidAId }] },
      idempotencyKey: 'slice6_r1_single_anchor_future_01',
    })
    expect(crossDeliverFuture).toEqual({
      status: 'ok',
      contract: CONTRACT,
      admission: { version: LEARN_HELP_ADMISSION_VERSION, status: 'authorized', authorizations: [] },
    })
    const interveningRows = await f.t.run(async (ctx) => {
      const all = await ctx.db.query('learnAssessmentExposures')
        .withIndex('by_userId', q => q.eq('userId', deliveryIdentity.tokenIdentifier))
        .collect()
      return all.filter(row => row.learningVoidId === f.graph.learningVoidId && row.provenanceVersion === 'learn-v2.intervening-learning.v1')
    })
    expect(interveningRows).toHaveLength(0)
    expect(stampB.epochId).toBe(treatmentEpochB.epochId)
  })

  test('P1 #2: rejects split-stamped v2_mission threads and split-pilot parent voids or folders across legacy and treatment help admission', async () => {
    const t = convexTest(schema, modules)
    const userId = deliveryIdentity.tokenIdentifier
    const stampA = refFor(treatmentEpochA)
    const stampB = refFor(treatmentEpochB)
    enableEpochs([treatmentEpochA, treatmentEpochB])

    const ids = await t.run(async (ctx) => {
      await ctx.db.insert('users', {
        tokenIdentifier: userId,
        name: 'Regression Owner',
        learnV2Entitlement: { enabled: true, updatedAt: BASE_NOW },
        learnTeachingMembership: {
          version: LEARN_TEACHING_MEMBERSHIP_VERSION,
          arm: 'treatment',
          epochId: treatmentEpochA.epochId,
          digest: treatmentEpochA.digest,
          boundAt: BASE_NOW,
        },
      })
      const normalFolderId = await ctx.db.insert('folders', {
        userId, name: 'Normal Folder', documentCount: 0,
      })
      const pilotFolderId = await ctx.db.insert('folders', {
        userId, name: 'Pilot Folder', documentCount: 0,
      })
      const stampedVoidAId = await ctx.db.insert('learningVoids', {
        userId, folderId: normalFolderId, title: 'Void A', status: 'active', revision: 1,
        teachingExecutionRef: stampA, createdAt: BASE_NOW, updatedAt: BASE_NOW,
      })
      const unstampedVoidId = await ctx.db.insert('learningVoids', {
        userId, folderId: normalFolderId, title: 'Unstamped Void', status: 'active', revision: 1,
        createdAt: BASE_NOW, updatedAt: BASE_NOW,
      })
      const stampedVoidBId = await ctx.db.insert('learningVoids', {
        userId, folderId: normalFolderId, title: 'Void B', status: 'active', revision: 1,
        teachingExecutionRef: stampB, createdAt: BASE_NOW, updatedAt: BASE_NOW,
      })
      const pilotParentVoidId = await ctx.db.insert('learningVoids', {
        userId, folderId: normalFolderId, title: 'Pilot Parent Void', status: 'active', revision: 1,
        pilotScoped: true, teachingExecutionRef: stampA, createdAt: BASE_NOW, updatedAt: BASE_NOW,
      })
      const voidInPilotFolderId = await ctx.db.insert('learningVoids', {
        userId, folderId: pilotFolderId, title: 'Void In Pilot Folder', status: 'active', revision: 1,
        teachingExecutionRef: stampA, createdAt: BASE_NOW, updatedAt: BASE_NOW,
      })
      await ctx.db.patch(pilotFolderId, { pilotSpaceId: voidInPilotFolderId })
      const sourceIdentityId = await ctx.db.insert('learnSourceIdentities', {
        userId, learningVoidId: voidInPilotFolderId, origin: 'folder_document', externalKey: 'r1-pilot-folder-doc',
      })
      const snapshotInPilotFolderId = await ctx.db.insert('learnSourceSnapshots', {
        userId, sourceIdentityId, learningVoidId: voidInPilotFolderId, folderId: pilotFolderId,
        sourceRevision: 'rev-1', contentHash: 'b'.repeat(64),
        revision: 1, recordRevision: 1, status: 'user_accepted', createdAt: BASE_NOW, updatedAt: BASE_NOW,
      })

      const makeMissionThread = (learningVoidId: Id<'learningVoids'>, stamp?: StoredLearnTeachingExecutionRef) =>
        ctx.db.insert('learningThreads', {
          userId,
          authorityKind: 'v2_mission',
          learningVoidId,
          originalNeed: 'Mission thread',
          outcome: 'Mission thread',
          outcomeProvenance: 'need_fallback',
          intent: 'understand',
          availableTime: '15',
          sourceScope: { kind: 'none' },
          evidenceState: 'none',
          lifecycle: 'active',
          revision: 1,
          ...(stamp ? { teachingExecutionRef: stamp } : {}),
          createdAt: BASE_NOW,
          updatedAt: BASE_NOW,
        })

      return {
        voidInPilotFolderId,
        snapshotInPilotFolderId,
        // Unstamped thread under stamped void -> legacy MUST deny
        unstampedThreadStampedVoid: await makeMissionThread(stampedVoidAId),
        // Stamped thread under unstamped void -> treatment MUST refuse
        stampedThreadUnstampedVoid: await makeMissionThread(unstampedVoidId, stampA),
        // Stamped epochA thread under epochB void -> treatment MUST refuse
        stampedThreadCrossEpochVoid: await makeMissionThread(stampedVoidBId, stampA),
        // Stamped epochA thread under pilot-scoped parent void -> treatment MUST refuse
        stampedThreadPilotParentVoid: await makeMissionThread(pilotParentVoidId, stampA),
        // Stamped epochA thread under non-pilot void inside pilot folder -> treatment MUST refuse
        stampedThreadPilotFolderVoid: await makeMissionThread(voidInPilotFolderId, stampA),
        // Valid stamped epochA thread under stamped epochA void in normal folder -> treatment MUST allow
        validStampedThread: await makeMissionThread(stampedVoidAId, stampA),
      }
    })
    const owner = t.withIdentity(deliveryIdentity)

    // 2a. Legacy admitHelp & deliverHelp MUST deny unstamped v2_mission thread with stamped parent void
    // under both responses=true and responses=false.
    for (const responses of [true, false]) {
      setMeasurementCaps({ responses })
      const legacyAdmit = await owner.mutation(api.learnV2Assistance.admitHelp, {
        version: LEARN_HELP_ADMISSION_VERSION,
        kind: 'chat',
        scope: { references: [{ kind: 'thread', id: ids.unstampedThreadStampedVoid }] },
        idempotencyKey: `slice6_r1_legacy_split_admit_${String(responses)}`,
      })
      expect(legacyAdmit).toEqual({
        version: LEARN_HELP_ADMISSION_VERSION,
        status: 'denied',
        reasonCode: 'unavailable',
      })
      const legacyDeliver = await owner.mutation(api.learnV2Assistance.deliverHelp, {
        version: LEARN_HELP_ADMISSION_VERSION,
        kind: 'chat',
        scope: { references: [{ kind: 'thread', id: ids.unstampedThreadStampedVoid }] },
        idempotencyKey: `slice6_r1_legacy_split_deliver_${String(responses)}`,
      })
      expect(legacyDeliver).toEqual({
        version: LEARN_HELP_ADMISSION_VERSION,
        status: 'denied',
        reasonCode: 'unavailable',
      })
    }

    // 2b. Treatment admitHelp & deliverHelp MUST reject split-stamped, cross-epoch, pilot-parent, and pilot-folder anchors.
    setMeasurementCaps({ responses: true })
    for (const [label, reference] of [
      ['unstamped_parent', { kind: 'thread' as const, id: ids.stampedThreadUnstampedVoid }],
      ['cross_epoch_parent', { kind: 'thread' as const, id: ids.stampedThreadCrossEpochVoid }],
      ['pilot_parent_void', { kind: 'thread' as const, id: ids.stampedThreadPilotParentVoid }],
      ['pilot_folder_thread', { kind: 'thread' as const, id: ids.stampedThreadPilotFolderVoid }],
      ['pilot_folder_void', { kind: 'learning_void' as const, id: ids.voidInPilotFolderId }],
      ['pilot_folder_snapshot', { kind: 'source_snapshot' as const, id: ids.snapshotInPilotFolderId }],
    ] as const) {
      const res = await owner.mutation(api.learnV2Teaching.admitHelp, {
        contract: CONTRACT,
        version: LEARN_HELP_ADMISSION_VERSION,
        kind: 'chat',
        scope: { references: [reference] },
        idempotencyKey: `slice6_r1_treat_reject_${label}`,
      })
      expect(res, label).toEqual({ status: 'unavailable' })
    }

    // Control: valid stamped epochA v2_mission thread with matching non-pilot parent void + live folder succeeds.
    const validRes = await owner.mutation(api.learnV2Teaching.admitHelp, {
      contract: CONTRACT,
      version: LEARN_HELP_ADMISSION_VERSION,
      kind: 'chat',
      scope: { references: [{ kind: 'thread', id: ids.validStampedThread }] },
      idempotencyKey: 'slice6_r1_treat_valid_thread_01',
    })
    expect(validRes).toEqual({
      status: 'ok',
      contract: CONTRACT,
      admission: { version: LEARN_HELP_ADMISSION_VERSION, status: 'ordinary' },
    })
  })

  test('P2 #4: validates admitHelpSchema (idempotencyKey and <= 64 references) in learnV2Teaching.admitHelp/deliverHelp even when responses=false', async () => {
    const t = convexTest(schema, modules)
    const userId = deliveryIdentity.tokenIdentifier
    const stampA = refFor(treatmentEpochA)
    enableEpochs([treatmentEpochA])
    setMeasurementCaps({ responses: false })

    const voidAId = await t.run(async (ctx) => {
      await ctx.db.insert('users', {
        tokenIdentifier: userId,
        name: 'Regression Owner',
        learnV2Entitlement: { enabled: true, updatedAt: BASE_NOW },
        learnTeachingMembership: {
          version: LEARN_TEACHING_MEMBERSHIP_VERSION,
          arm: 'treatment',
          epochId: treatmentEpochA.epochId,
          digest: treatmentEpochA.digest,
          boundAt: BASE_NOW,
        },
      })
      const folderId = await ctx.db.insert('folders', { userId, name: 'Folder', documentCount: 0 })
      return await ctx.db.insert('learningVoids', {
        userId, folderId, title: 'Void A', status: 'active', revision: 1,
        teachingExecutionRef: stampA, createdAt: BASE_NOW, updatedAt: BASE_NOW,
      })
    })
    const owner = t.withIdentity(deliveryIdentity)

    // Empty / invalid idempotencyKey MUST reject even with responses=false.
    await expect(owner.mutation(api.learnV2Teaching.admitHelp, {
      contract: CONTRACT,
      version: LEARN_HELP_ADMISSION_VERSION,
      kind: 'chat',
      scope: { references: [{ kind: 'learning_void', id: voidAId }] },
      idempotencyKey: '',
    })).rejects.toThrow()

    await expect(owner.mutation(api.learnV2Teaching.deliverHelp, {
      contract: CONTRACT,
      version: LEARN_HELP_ADMISSION_VERSION,
      kind: 'chat',
      scope: { references: [{ kind: 'learning_void', id: voidAId }] },
      idempotencyKey: 'short',
    })).rejects.toThrow()

    // >64 references MUST reject before iterating DB reads even with responses=false.
    const tooManyRefs = Array.from({ length: 65 }, () => ({ kind: 'learning_void' as const, id: voidAId }))
    await expect(owner.mutation(api.learnV2Teaching.admitHelp, {
      contract: CONTRACT,
      version: LEARN_HELP_ADMISSION_VERSION,
      kind: 'chat',
      scope: { references: tooManyRefs },
      idempotencyKey: 'slice6_r1_too_many_refs_01',
    })).rejects.toThrow()

    // Valid request with responses=false still succeeds cleanly.
    const ok = await owner.mutation(api.learnV2Teaching.admitHelp, {
      contract: CONTRACT,
      version: LEARN_HELP_ADMISSION_VERSION,
      kind: 'chat',
      scope: { references: [{ kind: 'learning_void', id: voidAId }] },
      idempotencyKey: 'slice6_r1_valid_responses_off_01',
    })
    expect(ok).toEqual({
      status: 'ok',
      contract: CONTRACT,
      admission: { version: LEARN_HELP_ADMISSION_VERSION, status: 'ordinary' },
    })
  })

  test('P2 #5: startCanvasSession ordinary replay path rejects a split-stamped coldGrant', async () => {
    vi.stubEnv('LEARN_ADAPTIVE_EXPERIENCE_ENABLED', 'true')
    disableEpochs()
    setMeasurementCaps({ delivery: true, responses: true, enrollment: true, scoring: true, dueWork: true })
    const definition = {
      configurationId: 'slice6-r1.canvas',
      configurationVersion: 'slice6-r1.canvas.v1',
      kind: 'measurement_rubric' as const,
      requestedModel: 'synthetic/model',
      endpoint: null,
      identity: {
        mappingVersion: 'synthetic.identity.v1',
        canonicalModel: 'synthetic/model',
        family: 'synthetic',
        snapshotAssurance: 'unknown' as const,
        verifiedReturnedModels: [],
      },
    }
    const saved = await sealLearnScorerConfiguration(definition)
    const baselineDef = { ...definition, configurationId: 'slice6-r1.baseline', kind: 'legacy_baseline' as const }
    const legacy = await sealLearnScorerConfiguration(baselineDef)
    const registry = await createLearnScorerRegistry({
      epoch: 'synthetic.epoch.v1',
      configurations: [
        { definition, expectedDigest: saved.binding.configurationDigest },
        { definition: baselineDef, expectedDigest: legacy.binding.configurationDigest },
      ],
      legacyAllowlist: [baselineDef.configurationId],
      prospectiveConfigurationId: null,
    })
    registryControl.scorer = { registry, saved, legacy }
    registryControl.protocol = { ...syntheticDeliveryProtocol(BASE_NOW, true), scoringBinding: saved.binding }
    const f = await canvasFamilyFixture(saved.binding, { rubric: true, transactionLimits: true })
    const contentId = await publishDeliveryTeaching(f)
    const blocks = await f.t.run(ctx => ctx.db.query('sessionContentBlocks')
      .withIndex('by_userId_and_sessionContentId_and_order', q =>
        q.eq('userId', deliveryIdentity.tokenIdentifier).eq('sessionContentId', contentId))
      .take(16))
    await f.owner.run(ctx => prepareAndRegisterInstructionalArtifactsForOwner(ctx, deliveryIdentity.tokenIdentifier, {
      artifacts: blocks.map(block => ({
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
    await f.t.run(async (ctx) => {
      const user = (await ctx.db.query('users')
        .withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', deliveryIdentity.tokenIdentifier))
        .unique())!
      await ctx.db.patch(user._id, {
        learnAdaptiveExperienceEntitlement: { enabled: true, updatedAt: BASE_NOW },
      })
    })
    Object.assign(ADAPTIVE_V2_PILOT_MANIFEST, {
      pilotApproved: true,
      startsAt: new Date(BASE_NOW - 86_400_000).toISOString(),
      endsAt: new Date(BASE_NOW + 40 * 86_400_000).toISOString(),
      cohort: {
        ...ORIGINAL_ADAPTIVE_MANIFEST.cohort,
        subjectHashes: [await privacyDigest(['adaptive-v2-pilot-cohort.v1', deliveryIdentity.tokenIdentifier])],
      },
      modelPolicies: [{ model: 'synthetic/model', inputUsdPerMillionTokens: 0.1, outputUsdPerMillionTokens: 0.1 }],
      productControls: {
        ...ORIGINAL_ADAPTIVE_MANIFEST.productControls,
        maxDispatchesPerHour: 4,
        maxDispatchesPerDay: 8,
        maxConcurrent: 2,
        maxReservedMicroUsdPerDay: 100_000,
      },
      rollback: {
        ...ORIGINAL_ADAPTIVE_MANIFEST.rollback,
        ownerSubjectHash: await privacyDigest(['adaptive-v2-rollback-owner.tokenIdentifier-sha256.v1', deliveryIdentity.tokenIdentifier]),
      },
    })
    vi.stubEnv('LEARN_ADAPTIVE_V2_PILOT_MANIFEST', ADAPTIVE_V2_PILOT_MANIFEST.version)
    vi.stubEnv('OPENROUTER_API_KEY', 'test-r1-canvas-key')
    vi.stubEnv('CF_ACCOUNT_ID', 'synthetic-account')
    vi.stubEnv('CLOUDFLARE_AI_GATEWAY_ID', 'synthetic-gateway')

    // Run an ordinary Canvas cold check -> submit -> score -> startCanvasSession (creating the prior replay receipt).
    const preparedCanvas = await f.owner.mutation(api.learnAdaptiveCanvas.prepareCanvasSession, {
      studySessionId: f.graph.studySessionId,
      expectedSessionRevision: 2,
      idempotencyKey: 'slice6_r1_canvas_prepare_01',
    })
    expect(preparedCanvas).toEqual({
      kind: 'prepared',
      assessmentOpportunityId: expect.any(String),
      sessionContentId: expect.any(String),
    })

    const coldOpp = (await f.t.run(ctx => ctx.db.query('learnAssessmentOpportunities')
      .withIndex('by_userId', q => q.eq('userId', deliveryIdentity.tokenIdentifier))
      .take(8))).find(row => row.purpose.kind === 'measurement_cold')!
    if (coldOpp.contextPins.kind !== 'session' || !coldOpp.contextPins.canvas) throw new Error('Expected Canvas cold check')
    const attachedCold = await f.owner.mutation(api.learnAdaptiveCanvas.attachReadySession, {
      studySessionId: coldOpp.contextPins.studySessionId,
      expectedSessionRevision: coldOpp.contextPins.sessionRevision,
      idempotencyKey: 'slice6_r1_canvas_attach_cold_01',
    })
    if (attachedCold.kind !== 'attached') throw new Error(`Expected cold attachment: ${JSON.stringify(attachedCold)}`)
    const canvas = (await f.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: attachedCold.threadId }))!
    const receipt = await f.owner.mutation(api.learnAdaptiveCanvas.submitCanvasResponse, {
      threadId: attachedCold.threadId,
      activityId: attachedCold.activityId,
      studySessionId: coldOpp.contextPins.studySessionId,
      expectedRevision: canvas.thread.revision,
      expectedSessionRevision: canvas.session.revision,
      response: 'Ordinary baseline cold check response for Canvas replay test.',
      confidence: 3,
      idempotencyKey: 'slice6_r1_canvas_submit_cold_01',
    })
    if (receipt.kind !== 'accepted') throw new Error('Expected cold response accepted')
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      id: 'gen-r1-canvas-score',
      model: 'synthetic/model',
      choices: [{
        index: 0,
        finish_reason: 'stop',
        message: {
          role: 'assistant',
          content: JSON.stringify({
            criterionResults: [{ key: 'private-criterion', awarded: true }],
            misconceptionTags: [],
          }),
        },
      }],
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
      openrouter_metadata: {
        requested: 'synthetic/model',
        strategy: 'direct',
        attempt: 1,
        endpoints: { available: [{ provider: 'Synthetic Provider', model: 'synthetic/model', selected: true }] },
        pipeline: [],
      },
    }), { status: 200, headers: { 'content-type': 'application/json' } })))
    expect(await f.owner.action(api.learnAdaptive.submitResponse, {
      threadId: attachedCold.threadId,
      activityId: attachedCold.activityId,
      submissionId: receipt.submissionId,
      idempotencyKey: 'slice6_r1_canvas_score_cold_01',
    })).toMatchObject({ kind: 'accepted', status: 'completed' })

    const startArgs = {
      studySessionId: f.graph.studySessionId,
      expectedSessionRevision: 2,
      expectedContentRevision: 1,
      idempotencyKey: 'slice6_r1_canvas_start_replay_01',
    }
    const firstStart = await f.owner.mutation(api.learnAdaptiveCanvas.startCanvasSession, startArgs)
    expect(firstStart).toMatchObject({ kind: 'attached', replayed: false })

    // Confirm ordinary replay works while coldGrant is unstamped.
    const ordinaryReplay = await f.owner.mutation(api.learnAdaptiveCanvas.startCanvasSession, startArgs)
    expect(ordinaryReplay).toMatchObject({ kind: 'attached', replayed: true })

    // Now split-stamp ONLY coldGrant while leaving cold and coldResponse unstamped, and enable D1 epochs.
    await f.t.run(async (ctx) => {
      const cold = (await ctx.db.get(coldOpp._id))!
      expect(cold.teachingExecutionRef).toBeUndefined()
      expect(cold.deliveryGrantId).toBeTruthy()
      await ctx.db.patch(cold.deliveryGrantId!, { teachingExecutionRef: refFor(treatmentEpochA) })
    })
    enableEpochs([treatmentEpochA])

    const splitReplay = await f.owner.mutation(api.learnAdaptiveCanvas.startCanvasSession, startArgs)
    expect(splitReplay).toEqual({ kind: 'not_admitted', reasonCode: 'disclosure_unknown', observations: 'no_observations' })

    // R2 P2 #2: unstamp coldGrant and verify canvasAssessmentScope rejects split-stamped content, opportunity, and session
    // on both startCanvasSession replay and getCanvas (even with responses=false).
    const replayRefs = await f.t.run(async (ctx) => {
      const cold = (await ctx.db.get(coldOpp._id))!
      await ctx.db.patch(cold.deliveryGrantId!, { teachingExecutionRef: undefined })
      if (firstStart.kind !== 'attached') throw new Error('Expected attached thread')
      const thread = (await ctx.db.get(firstStart.threadId))!
      const activity = (await ctx.db.get(thread.currentActivityId!))!
      const appContent = (await ctx.db.get(activity.sessionContentId!))!
      const appSession = (await getLearnSession(ctx, appContent.studySessionId))!
      const appOppId = appSession.assessmentOpportunityId ?? appContent.assessmentOpportunityId
      if (!appOppId) throw new Error('Expected application opportunity')
      return {
        threadId: thread._id,
        appContentId: appContent._id,
        appSessionId: appSession._id,
        appOppId,
      }
    })
    const stampA = refFor(treatmentEpochA)

    // Split-stamp ONLY scope.content -> startCanvasSession replay AND getCanvas (responses=false) fail closed.
    await f.t.run(ctx => ctx.db.patch(replayRefs.appContentId, { teachingExecutionRef: stampA }))
    expect(await f.owner.mutation(api.learnAdaptiveCanvas.startCanvasSession, startArgs))
      .toEqual({ kind: 'not_admitted', reasonCode: 'session_unavailable', observations: 'no_observations' })
    setMeasurementCaps({ delivery: true, responses: false, enrollment: true, scoring: true, dueWork: true })
    expect(await f.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: replayRefs.threadId })).toBeNull()
    setMeasurementCaps({ delivery: true, responses: true, enrollment: true, scoring: true, dueWork: true })
    await f.t.run(ctx => ctx.db.patch(replayRefs.appContentId, { teachingExecutionRef: undefined }))

    // Split-stamp ONLY scope.opportunity -> startCanvasSession replay AND getCanvas (responses=false) fail closed.
    await f.t.run(ctx => ctx.db.patch(replayRefs.appOppId, { teachingExecutionRef: stampA }))
    expect(await f.owner.mutation(api.learnAdaptiveCanvas.startCanvasSession, startArgs))
      .toEqual({ kind: 'not_admitted', reasonCode: 'session_unavailable', observations: 'no_observations' })
    setMeasurementCaps({ delivery: true, responses: false, enrollment: true, scoring: true, dueWork: true })
    expect(await f.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: replayRefs.threadId })).toBeNull()
    setMeasurementCaps({ delivery: true, responses: true, enrollment: true, scoring: true, dueWork: true })
    await f.t.run(ctx => ctx.db.patch(replayRefs.appOppId, { teachingExecutionRef: undefined }))

    // Split-stamp ONLY scope.session (both studySessions and its compact learnSessionStates row) -> getCanvas (responses=false) fails closed.
    await f.t.run(async (ctx) => {
      await ctx.db.patch(replayRefs.appSessionId, { teachingExecutionRef: stampA })
      const state = await ctx.db.query('learnSessionStates')
        .withIndex('by_sessionId', q => q.eq('sessionId', replayRefs.appSessionId))
        .unique()
      if (state) await ctx.db.patch(state._id, { teachingExecutionRef: stampA })
    })
    setMeasurementCaps({ delivery: true, responses: false, enrollment: true, scoring: true, dueWork: true })
    expect(await f.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: replayRefs.threadId })).toBeNull()
    await f.t.run(async (ctx) => {
      await ctx.db.patch(replayRefs.appSessionId, { teachingExecutionRef: undefined })
      const state = await ctx.db.query('learnSessionStates')
        .withIndex('by_sessionId', q => q.eq('sessionId', replayRefs.appSessionId))
        .unique()
      if (state) await ctx.db.patch(state._id, { teachingExecutionRef: undefined })
    })
  })

  test('P2 #6: authorizePostSealPractice rejects cross-epoch (assessmentOpportunityId, responseSlotId) pairs even when responses=false', async () => {
    const f = await seedStampedPostSealFixture({
      epoch: treatmentEpochA,
      pass: false,
      score: true,
      extraEpochs: [treatmentEpochB],
    })
    const opened = await f.owner.mutation(api.learnV2Teaching.openPostSealPractice, {
      contract: CONTRACT,
      ...f.reference,
    })
    if (opened.status !== 'ok' || opened.teaching.status !== 'available' || !opened.teaching.practice) {
      throw new Error('Expected open post-seal practice')
    }
    const slotId = opened.teaching.practice.responseSlotId

    // Create a second stamped epochB graph so slotId (and its scope) are validly owned and stamped with epochB,
    // while f.opportunity remains stamped with epochA.
    const slotBId = await f.t.run(async (ctx) => {
      const slotA = (await ctx.db.get(slotId))!
      const voidA = (await ctx.db.get(f.graph.learningVoidId))!
      const objA = (await ctx.db.get(f.graph.objectiveId))!
      const stampB = refFor(treatmentEpochB)

      const voidBId = await ctx.db.insert('learningVoids', {
        userId: voidA.userId,
        folderId: voidA.folderId,
        title: 'Epoch B Void',
        status: 'active',
        revision: 1,
        teachingExecutionRef: stampB,
        createdAt: BASE_NOW,
        updatedAt: BASE_NOW,
      })
      const blueprintBId = await ctx.db.insert('learnBlueprints', {
        userId: voidA.userId,
        learningVoidId: voidBId,
        revision: 1,
        createdAt: BASE_NOW,
      })
      const bpRevBId = await ctx.db.insert('learnBlueprintRevisions', {
        userId: voidA.userId,
        learningVoidId: voidBId,
        blueprintId: blueprintBId,
        revision: 1,
        recordRevision: 1,
        status: 'accepted',
        teachingExecutionRef: stampB,
        createdAt: BASE_NOW,
        updatedAt: BASE_NOW,
      })
      const objBId = await ctx.db.insert('learnObjectives', {
        userId: voidA.userId,
        blueprintRevisionId: bpRevBId,
        order: 0,
        title: objA.title,
        depth: objA.depth,
        assessmentContract: objA.assessmentContract,
      })
      if (slotA.scopeKind !== 'v2') throw new Error('Expected v2 practice slot')
      const { _id: _omitId, _creationTime: _omitCreated, ...slotTemplate } = slotA
      return await ctx.db.insert('learnResponseSlots', {
        ...slotTemplate,
        learningVoidId: voidBId,
        blueprintRevisionId: bpRevBId,
        objectiveId: objBId,
        blueprintRecordRevision: 1,
        contextPins: { kind: 'calibration' },
        slotKey: 'post-seal:cross-epoch-b',
        status: 'open',
        revision: 1,
        teachingExecutionRef: stampB,
      })
    })

    // Turn responses OFF while both treatment epochs remain active: cross-epoch pair MUST return unavailable (not disabled)!
    setMeasurementCaps({ responses: false })
    const crossEpochRes = await f.owner.mutation(api.learnV2Teaching.authorizePostSealPractice, {
      contract: CONTRACT,
      version: LEARN_V2_POST_SEAL_TEACHING_VERSION,
      assessmentOpportunityId: f.opportunity._id,
      target: { responseSlotId: slotBId },
      expectedRevision: 1,
      kind: 'hint',
      idempotencyKey: 'slice6_r1_cross_epoch_practice_off_01',
    })
    expect(crossEpochRes).toEqual({ status: 'unavailable' })

    // Control: matching same-epoch pair returns `disabled` when responses=false.
    const sameEpochRes = await f.owner.mutation(api.learnV2Teaching.authorizePostSealPractice, {
      contract: CONTRACT,
      version: LEARN_V2_POST_SEAL_TEACHING_VERSION,
      assessmentOpportunityId: f.opportunity._id,
      target: { responseSlotId: slotId },
      expectedRevision: 1,
      kind: 'hint',
      idempotencyKey: 'slice6_r1_same_epoch_practice_off_01',
    })
    expect(sameEpochRes).toEqual({
      status: 'ok',
      contract: CONTRACT,
      authorization: { version: LEARN_V2_POST_SEAL_TEACHING_VERSION, status: 'denied', reasonCode: 'disabled' },
    })
  })

  test('R2 P1 #1 + P2 #1: learnV2Teaching.recordAssistanceUse pins guard to Session A epoch and never grants, denies, mutates, or records intervening learning on Epoch B checks', async () => {
    const f = await seedStampedPostSealFixture({
      epoch: treatmentEpochB,
      openCheck: true,
      extraEpochs: [treatmentEpochA],
    })
    const stampA = refFor(treatmentEpochA)
    const userId = deliveryIdentity.tokenIdentifier

    // Convert Epoch B's open check into a non-test-only open check (`independent_application`, `test_open`)
    // and seed a complete Epoch A learningVoid + plan + in_progress session + content sharing the exact same folder.
    const { sessionAId } = await f.t.run(async (ctx) => {
      await ctx.db.patch(f.opportunity._id, {
        purpose: { kind: 'independent_application' },
        phase: 'test_open',
        revision: f.opportunity.revision + 1,
      })
      const voidB = (await ctx.db.get(f.graph.learningVoidId))!
      const objB = (await ctx.db.get(f.graph.objectiveId))!

      const voidAId = await ctx.db.insert('learningVoids', {
        userId,
        folderId: voidB.folderId,
        title: 'Epoch A Void For RecordAssistanceUse',
        status: 'active',
        revision: 1,
        teachingExecutionRef: stampA,
        createdAt: BASE_NOW,
        updatedAt: BASE_NOW,
      })
      const bpAId = await ctx.db.insert('learnBlueprints', {
        userId,
        learningVoidId: voidAId,
        revision: 1,
        createdAt: BASE_NOW,
      })
      const bpRevAId = await ctx.db.insert('learnBlueprintRevisions', {
        userId,
        learningVoidId: voidAId,
        blueprintId: bpAId,
        revision: 1,
        recordRevision: 1,
        status: 'accepted',
        acceptedAt: BASE_NOW,
        teachingExecutionRef: stampA,
        createdAt: BASE_NOW,
        updatedAt: BASE_NOW,
      })
      await ctx.db.patch(voidAId, { activeBlueprintRevisionId: bpRevAId })
      const objAId = await ctx.db.insert('learnObjectives', {
        userId,
        blueprintRevisionId: bpRevAId,
        order: 0,
        title: 'Epoch A Objective',
        depth: 'working',
        assessmentContract: objB.assessmentContract,
      })
      const planAId = await ctx.db.insert('studyPlans', {
        userId,
        learningVoidId: voidAId,
        revision: 1,
        teachingExecutionRef: stampA,
        createdAt: BASE_NOW,
      })
      const planRevAId = await ctx.db.insert('studyPlanRevisions', {
        userId,
        learningVoidId: voidAId,
        studyPlanId: planAId,
        revision: 1,
        recordRevision: 1,
        blueprintRevisionId: bpRevAId,
        blueprintRecordRevision: 1,
        status: 'accepted',
        acceptedAt: BASE_NOW,
        timezone: 'UTC',
        teachingExecutionRef: stampA,
        createdAt: BASE_NOW,
        updatedAt: BASE_NOW,
      })
      await ctx.db.patch(planAId, { activeRevisionId: planRevAId })
      const sessionAId = await ctx.db.insert('studySessions', {
        userId,
        studyPlanRevisionId: planRevAId,
        primaryObjectiveId: objAId,
        status: 'in_progress',
        revision: 1,
        scheduledStartAt: BASE_NOW,
        teachingExecutionRef: stampA,
      })
      const contentAId = await ctx.db.insert('sessionContent', {
        userId,
        studySessionId: sessionAId,
        studyPlanRevisionId: planRevAId,
        blueprintRevisionId: bpRevAId,
        objectiveId: objAId,
        revision: 1,
        status: 'published',
        inputDigest: `sha256:${'c'.repeat(64)}`,
        generatorVersion: 'slice6.r2.v1',
        teachingExecutionRef: stampA,
        createdAt: BASE_NOW,
        publishedAt: BASE_NOW,
      })
      await ctx.db.patch(sessionAId, {
        startedSessionContentId: contentAId,
        startedSessionContentRevision: 1,
      })
      await ctx.db.insert('sessionContentBlocks', {
        userId,
        sessionContentId: contentAId,
        order: 0,
        kind: 'faded_example',
        content: 'Epoch A hint content for recordAssistanceUse.',
      })
      const srcIdentityAId = await ctx.db.insert('learnSourceIdentities', {
        userId,
        learningVoidId: voidAId,
        origin: 'user_url',
        externalKey: 'slice6-r2-void-a-source',
        canonicalUrl: 'https://slice6.example/void-a-source',
      })
      const snapAId = await ctx.db.insert('learnSourceSnapshots', {
        userId,
        sourceIdentityId: srcIdentityAId,
        learningVoidId: voidAId,
        blueprintRevisionId: bpRevAId,
        folderId: voidB.folderId,
        revision: 1,
        recordRevision: 1,
        status: 'user_accepted',
        effectiveStatus: 'user_accepted',
        rightsStatus: 'permitted',
        conflictStatus: 'clear',
        privateLocator: 'https://slice6.example/void-a-source',
        contentHash: 'd'.repeat(64),
        sourceRevision: 'source-a.v1',
        createdAt: BASE_NOW,
        updatedAt: BASE_NOW,
      })
      await ctx.db.patch(contentAId, {
        publicSourceSnapshotIds: [snapAId],
        publicSourceAuditStatus: 'web_tracked',
      })
      const excerptAId = await ctx.db.insert('learnSourceExcerpts', {
        userId,
        sourceSnapshotId: snapAId,
        locator: 'epoch-a:1',
        excerpt: 'Epoch A source excerpt.',
        rightsStatus: 'permitted',
      })
      const claimAId = await ctx.db.insert('sessionContentClaims', {
        userId,
        sessionContentId: contentAId,
        order: 0,
        claim: 'Epoch A claim for teaching scope resolution.',
      })
      await ctx.db.insert('learnClaimSupports', {
        userId,
        sessionContentClaimId: claimAId,
        sourceExcerptId: excerptAId,
        sourceSnapshotId: snapAId,
        verifierVersion: 'slice6.r2.verifier.v1',
        entailment: 'entailed',
        conflictStatus: 'clear',
      })
      return { sessionAId }
    })

    // 1. Overlapping open non-test-only Epoch B check -> recordAssistanceUse MUST deny with `unavailable`,
    // MUST NOT grant teaching exposures, MUST NOT insert requested_denied on Epoch B, and MUST NOT mutate Epoch B's session.
    const sessionBBefore = (await f.t.run(ctx => getLearnSession(ctx, f.graph.studySessionId)))!
    const deniedAssist = await f.owner.mutation(api.learnV2Teaching.recordAssistanceUse, {
      contract: CONTRACT,
      studySessionId: sessionAId,
      expectedSessionRevision: 1,
      kind: 'substantive_hint',
    })
    expect(deniedAssist).toEqual({
      status: 'ok',
      contract: CONTRACT,
      result: {
        admission: { version: LEARN_HELP_ADMISSION_VERSION, status: 'denied', reasonCode: 'unavailable' },
        value: null,
      },
    })
    const epochBStateAfterDenied = await f.t.run(async (ctx) => {
      const exposures = await ctx.db.query('learnAssessmentExposures')
        .withIndex('by_userId', q => q.eq('userId', userId))
        .collect()
      const oppBExposures = exposures.filter(row => row.assessmentOpportunityId === f.opportunity._id)
      const sessionB = (await getLearnSession(ctx, f.graph.studySessionId))!
      return {
        teachingGranted: oppBExposures.filter(row => row.purpose === 'teaching').length,
        requestedDenied: oppBExposures.filter(row => row.status === 'requested_denied').length,
        sessionB,
      }
    })
    expect(epochBStateAfterDenied.teachingGranted).toBe(0)
    expect(epochBStateAfterDenied.requestedDenied).toBe(0)
    expect(epochBStateAfterDenied.sessionB.assistanceRevision).toBe(sessionBBefore.assistanceRevision)
    expect(epochBStateAfterDenied.sessionB.substantiveHintUsedAt).toBe(sessionBBefore.substantiveHintUsedAt)

    // 2. Overlapping future unopened Epoch B check -> recordAssistanceUse on Session A records on Session A
    // and MUST NOT insert any intervening-learning exposure on Epoch B.
    await f.t.run(ctx => ctx.db.patch(f.opportunity._id, {
      phase: 'ready',
      openAt: BASE_NOW + 3_600_000,
      closeAt: BASE_NOW + 7_200_000,
      revision: f.opportunity.revision + 2,
    }))
    const recordedAssist = await f.owner.mutation(api.learnV2Teaching.recordAssistanceUse, {
      contract: CONTRACT,
      studySessionId: sessionAId,
      expectedSessionRevision: 1,
      kind: 'substantive_hint',
    })
    expect(recordedAssist).toMatchObject({
      status: 'ok',
      contract: CONTRACT,
      result: { status: 'recorded', replayed: false },
    })
    const interveningOnEpochB = await f.t.run(async (ctx) => {
      const all = await ctx.db.query('learnAssessmentExposures')
        .withIndex('by_userId', q => q.eq('userId', userId))
        .collect()
      return all.filter(row =>
        row.learningVoidId === f.graph.learningVoidId && row.provenanceVersion === 'learn-v2.intervening-learning.v1')
    })
    expect(interveningOnEpochB).toHaveLength(0)
  })

  test('R2 P1 #2: Today gate outage denies treatment calls and refused legacy calls on stamped anchors without mutating legacy Today interruption journals', async () => {
    disableEpochs()
    setMeasurementCaps({ delivery: true, responses: true, enrollment: true, scoring: true, dueWork: true })
    const f = await assessmentDeliveryFixture({ transactionLimits: true })
    const contentId = await publishDeliveryTeaching(f)
    const blocks = await f.t.run(ctx => ctx.db.query('sessionContentBlocks')
      .withIndex('by_userId_and_sessionContentId_and_order', q =>
        q.eq('userId', deliveryIdentity.tokenIdentifier).eq('sessionContentId', contentId))
      .take(16))
    await f.owner.run(ctx => prepareAndRegisterInstructionalArtifactsForOwner(ctx, deliveryIdentity.tokenIdentifier, {
      artifacts: blocks.map(block => ({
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
    const startedToday = await f.owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: f.graph.studySessionId,
      expectedSessionRevision: 2,
      expectedContentRevision: 1,
      idempotencyKey: 'slice6_r2_today_start_01',
      entryPoint: 'today',
    })
    expect(startedToday).toMatchObject({ status: 'assessment' })
    if (startedToday.status !== 'assessment') throw new Error('Expected assessment start')

    const userId = deliveryIdentity.tokenIdentifier
    const stampA = refFor(treatmentEpochA)

    // Seed an active ordinary Today admission ledger + authority on the unstamped opportunity,
    // plus a D-stamped voidA in the exact same folder.
    const { ordinaryVoidId, ordinaryOppId, stampedVoidId } = await f.t.run(async (ctx) => {
      const opp = (await ctx.db.query('learnAssessmentOpportunities').take(16))
        .find(row => row.purpose.kind === 'measurement_cold' && row.learningVoidId === f.graph.learningVoidId)!
      const assignmentId = opp.assignmentId ?? (await ctx.db.query('learnMeasurementAssignments')
        .withIndex('by_userId', q => q.eq('userId', userId))
        .first())!._id
      const ordinaryVoid = (await ctx.db.get(f.graph.learningVoidId))!
      const user = (await ctx.db.query('users')
        .withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId))
        .unique())!
      await ctx.db.patch(user._id, {
        hasTodayAdmissions: true,
        learnTeachingMembership: {
          version: LEARN_TEACHING_MEMBERSHIP_VERSION,
          arm: 'treatment',
          epochId: treatmentEpochA.epochId,
          digest: treatmentEpochA.digest,
          boundAt: BASE_NOW,
        },
      })
      const sessionPins = {
        kind: 'session' as const,
        studyPlanId: f.graph.studyPlanId,
        studyPlanRevisionId: f.graph.studyPlanRevisionId,
        planRevision: 1,
        planRecordRevision: 1,
        studySessionId: f.graph.studySessionId,
        sessionContentId: contentId,
        sessionRevision: 2,
        contentRevision: 1,
        contentInputDigest: `sha256:${'a'.repeat(64)}`,
        generatorVersion: 'synthetic.teaching.v1',
      }
      await ctx.db.patch(opp._id, {
        assignmentId,
        contextPins: sessionPins,
        todayAdmission: 'open',
        openAt: BASE_NOW - 60_000,
        closeAt: BASE_NOW + 3_600_000,
      })
      const authorityId = await ctx.db.insert('learnMeasurementTodayAuthorities', {
        userId,
        storageVersion: opp.storageVersion,
        createdAt: BASE_NOW,
        learningVoidId: f.graph.learningVoidId,
        opportunityId: opp._id,
        revision: 1,
        dependencyKeys: [],
        studyPlanId: f.graph.studyPlanId,
        activePlanRevisionId: f.graph.studyPlanRevisionId,
        planDistance: 0,
        teachingScope: { folders: [String(ordinaryVoid.folderId)], ancestors: [String(ordinaryVoid.folderId)], sourceDigests: [] },
      })
      await ctx.db.insert('learnMeasurementTodayLedgers', {
        userId,
        storageVersion: opp.storageVersion,
        createdAt: BASE_NOW,
        revision: 1,
        entries: [{
          opportunityId: opp._id,
          assignmentId,
          authorityId,
          authorityRevision: 1,
          revision: 1,
          learningVoidId: f.graph.learningVoidId,
          objectiveId: opp.objectiveId,
          studySessionId: sessionPins.studySessionId,
          sessionContentId: sessionPins.sessionContentId,
          sessionRevision: sessionPins.sessionRevision,
          surface: 'today',
          bindingDigest: `sha256:${'1'.repeat(64)}`,
          openAt: BASE_NOW - 60_000,
          closeAt: BASE_NOW + 3_600_000,
          admittedAt: BASE_NOW - 60_000,
          minimumPlayableMs: 60_000,
          protocolDigest: `sha256:${'2'.repeat(64)}`,
          playableUntil: BASE_NOW + 3_600_000,
        }],
      })
      const stampedVoidId = await ctx.db.insert('learningVoids', {
        userId,
        folderId: ordinaryVoid.folderId,
        title: 'Stamped Void Sharing Today Folder',
        status: 'active',
        revision: 1,
        teachingExecutionRef: stampA,
        createdAt: BASE_NOW,
        updatedAt: BASE_NOW,
      })
      return { ordinaryVoidId: f.graph.learningVoidId, ordinaryOppId: opp._id, stampedVoidId }
    })

    // Enable D1 epochs + trigger Today delivery gate outage (responses=false while delivery/enrollment/dueWork stay on).
    enableEpochs([treatmentEpochA])
    setMeasurementCaps({ delivery: true, responses: false, enrollment: true, scoring: true, dueWork: true })

    const readTodayInterruptions = () => f.t.run(async (ctx) => {
      const dueWork = await ctx.db.query('learnMeasurementDueWork')
        .withIndex('by_userId', q => q.eq('userId', userId))
        .collect()
      const events = await ctx.db.query('learnMeasurementTodayWindowEvents')
        .withIndex('by_userId_and_opportunityId_and_kind_and_effectiveAt', q =>
          q.eq('userId', userId).eq('opportunityId', ordinaryOppId).eq('kind', 'interrupted'))
        .collect()
      return {
        interruptedDueWork: dueWork.filter(row => row.todayDeliveryInterrupted === true).length,
        interruptedEvents: events.length,
      }
    })
    expect(await readTodayInterruptions()).toEqual({ interruptedDueWork: 0, interruptedEvents: 0 })

    // Trigger A: treatment admitHelp + deliverHelp on stampedVoidId MUST deny with `unavailable`
    // WITHOUT writing any Today gate interruption onto the ordinary legacy Today check!
    for (const fn of [api.learnV2Teaching.admitHelp, api.learnV2Teaching.deliverHelp] as const) {
      const res = await f.owner.mutation(fn, {
        contract: CONTRACT,
        version: LEARN_HELP_ADMISSION_VERSION,
        kind: 'chat',
        scope: { references: [{ kind: 'learning_void', id: stampedVoidId }] },
        idempotencyKey: 'slice6_r2_today_treat_no_mutate_01',
      })
      expect(res).toEqual({
        status: 'ok',
        contract: CONTRACT,
        admission: { version: LEARN_HELP_ADMISSION_VERSION, status: 'denied', reasonCode: 'unavailable' },
      })
      expect(await readTodayInterruptions()).toEqual({ interruptedDueWork: 0, interruptedEvents: 0 })
    }

    // Trigger B: refused legacy admitHelp + deliverHelp targeting stampedVoidId (alone or mixed with ordinaryVoidId)
    // MUST deny with `unavailable` WITHOUT mutating the ordinary legacy Today interruption journals!
    for (const refs of [
      [{ kind: 'learning_void' as const, id: stampedVoidId }],
      [{ kind: 'learning_void' as const, id: ordinaryVoidId }, { kind: 'learning_void' as const, id: stampedVoidId }],
    ]) {
      const legacyRes = await f.owner.mutation(api.learnV2Assistance.admitHelp, {
        version: LEARN_HELP_ADMISSION_VERSION,
        kind: 'chat',
        scope: { references: refs },
        idempotencyKey: `slice6_r2_today_legacy_refused_${refs.length}`,
      })
      expect(legacyRes).toEqual({
        version: LEARN_HELP_ADMISSION_VERSION,
        status: 'denied',
        reasonCode: 'unavailable',
      })
      expect(await readTodayInterruptions()).toEqual({ interruptedDueWork: 0, interruptedEvents: 0 })
    }

    // Control: an ordinary legacy call targeting ONLY unstamped ordinaryVoidId genuinely triggers the active Today gate
    // and records its interruption cleanly.
    const ordinaryControl = await f.owner.mutation(api.learnV2Assistance.admitHelp, {
      version: LEARN_HELP_ADMISSION_VERSION,
      kind: 'chat',
      scope: { references: [{ kind: 'learning_void', id: ordinaryVoidId }] },
      idempotencyKey: 'slice6_r2_today_ordinary_control_01',
    })
    expect(ordinaryControl).toEqual({
      version: LEARN_HELP_ADMISSION_VERSION,
      status: 'denied',
      reasonCode: 'unavailable',
    })
    const afterControl = await readTodayInterruptions()
    expect(afterControl.interruptedDueWork).toBe(1)
    expect(afterControl.interruptedEvents).toBe(1)
  })
})
