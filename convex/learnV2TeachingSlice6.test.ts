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
import { authorizeExport } from '../tests/fixtures/learn-v2-personal-export'
import { instructionalReservationSemanticAdapter, prepareAndRegisterInstructionalArtifactsForOwner } from './lib/learnV2ArtifactLineage'
import { collectNonLedgerOpenChecks, hasOpenLearnHelp } from './lib/learnV2HelpAdmission'
import { LEARN_REPORT_APPROVALS } from './lib/learnV2MeasurementReportAccess'
import { deleteMeasurementVoidBatch } from './lib/learnV2MeasurementRetention'
import { purgePostSealSourceLink } from './lib/learnV2PostSealRetention'
import { privacyDigest } from './lib/learnV2ResponsePrivacy'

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
    reports: false,
  },
  protocol: null as unknown,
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

const [CONTRACT] = LEARN_TEACHING_CONTRACTS
const BASE_NOW = Date.parse('2027-03-07T15:00:00Z')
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
  LEARN_REPORT_APPROVALS.length = 0
  vi.spyOn(instructionalReservationSemanticAdapter, 'compare').mockResolvedValue({ decision: 'pass', coverage: 'complete' })
})

afterEach(() => {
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

describe('D1 Slice 6: 26/26 schema completeness, storage validation, and default-off controls', () => {
  test('declares optional teachingExecutionRef on all 26/26 classified tables and keeps all production defaults OFF', () => {
    expect(Object.keys(LEARN_TEACHING_FIELD_CLASSIFICATION)).toHaveLength(26)
    expect(registryControl.actualApprovedEpochs).toEqual([])
    expect(APPROVED_LEARN_TEACHING_EPOCHS).toEqual([])
    expect(HAS_APPROVED_LEARN_TEACHING_EPOCHS).toBe(false)
    expect(registryControl.actualControls).toEqual({
      phaseDAdmission: false,
      phaseDCanvasAdmission: false,
    })
    expect(LEARN_TEACHING_ADMISSION_CONTROLS).toEqual({
      phaseDAdmission: false,
      phaseDCanvasAdmission: false,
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
