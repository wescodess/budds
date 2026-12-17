/// <reference types="vite/client" />
import { convexTest } from 'convex-test'
import { anyApi, makeFunctionReference, type ApiFromModules } from 'convex/server'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { api, internal } from './_generated/api'
import type { Doc, Id } from './_generated/dataModel'
import type { MutationCtx } from './_generated/server'
import schema from './schema'
import { readTodayAdmission, readTodayAdmissionLedger } from './lib/learnV2TodayAdmission'
import { privacyDigest, retainedSourceExcerpt, sourceBodyAvailable } from './lib/learnV2ResponsePrivacy'
import {
  MEASUREMENT_HARNESS_VERSION,
  MEASUREMENT_NOVELTY_VERSION,
  measurementDigest,
  measurementItemAdapters,
} from './lib/learnV2MeasurementItems'
import {
  collectMagnitudeSpecificConcepts,
  compareKeyedMeasurementFamily,
  detectKeyedOptionGiveawayCue,
  extractDirectedComparisons,
  generateKeyedMeasurementFamily,
  runKeyedMeasurementHarness,
  verifyKeyedFamilyEquivalence,
  verifyKeyedSourceKey,
} from './lib/learnV2KeyedMeasurementAdapter'
import { learnMeasurementProtocolSchema } from './lib/learnV2MeasurementAssignment'
import { LEARN_V2_PUBLIC_API_VERSION } from './lib/learnV2PublicContract'
import { measurementPromptMatches } from './lib/learnV2MeasurementChecks'
import { invalidateMeasurementSourceBatch } from './lib/learnV2MeasurementRetention'
import {
  LEARN_V2_ASSESSMENT_DISCLOSURE_VERSION,
  projectOwnerExport,
} from '../shared/learn-v2-assessment-disclosure'
import {
  LEARN_V2_RESPONSE_CONTRACT_VERSION,
  LEARN_V2_ASSISTANCE_POLICY_VERSION,
  LEARN_V2_VALIDITY_POLICY_VERSION,
} from '../shared/learn-v2-responses'
import { measurementPromptDigestPayload, type LearnDeliveredOption } from '../shared/learn-v2-measurement'
import { authorizeExport } from '../tests/fixtures/learn-v2-personal-export'
import { commitVerifiedPublicAccess, withdrawObservedPublicAccess } from './lib/learnPhaseGSourceAuthority'

const policy = vi.hoisted(() => ({
  delivery: false,
  enrollment: true,
  responses: true,
  scoring: true,
  protocol: null as unknown,
}))

const phaseFFlags = vi.hoisted(() => ({
  enabled: false,
  actualHasPhaseF: true,
}))

const commands = (anyApi as unknown as ApiFromModules<{
  learnV2MeasurementItems: typeof import('./learnV2MeasurementItems')
}>).learnV2MeasurementItems
const measurement = (anyApi as unknown as ApiFromModules<{
  learnV2Measurement: typeof import('./learnV2Measurement')
}>).learnV2Measurement

vi.mock('../shared/learn-m4-phase-f-planner', async (original) => {
  const value = await original<typeof import('../shared/learn-m4-phase-f-planner')>()
  phaseFFlags.actualHasPhaseF = value.HAS_M4_PHASE_F_CAPABILITIES
  return {
    ...value,
    get HAS_M4_PHASE_F_CAPABILITIES() { return phaseFFlags.enabled },
  }
})

vi.mock('../shared/learn-v2-measurement-storage-manifest', async original => {
  const value = await original<typeof import('../shared/learn-v2-measurement-storage-manifest')>()
  return {
    ...value,
    LEARN_MEASUREMENT_CAPABILITIES: {
      ...value.LEARN_MEASUREMENT_CAPABILITIES,
      get delivery() { return policy.delivery },
      todayCanvasChecks: false,
      get enrollment() { return policy.enrollment },
      get responses() { return policy.responses },
      get scoring() { return policy.scoring },
    },
  }
})

vi.mock('./lib/learnV2MeasurementAssignment', async original => {
  const value = await original<typeof import('./lib/learnV2MeasurementAssignment')>()
  return {
    ...value,
    getFrozenLearnMeasurementProtocol: () => policy.protocol,
  }
})

const modules = import.meta.glob('./**/*.ts')
const OWNER = { tokenIdentifier: 'https://auth.example|m4-06b-owner', subject: 'm4-06b-owner' }
const FOREIGN = { tokenIdentifier: 'https://auth.example|m4-06b-foreign', subject: 'm4-06b-foreign' }

const RUBRIC = {
  version: 'learn-v2.assessment.v1' as const,
  kind: 'machine_checkable' as const,
  responseFormat: 'short_text' as const,
  instructions: 'Apply the source rule.',
  passingScorePercent: 80 as const,
  criteria: [{ key: 'accuracy', description: 'PRIVATE-ORDINARY-RUBRIC-CRITERION', weightPercent: 100 }],
}

const MATCHING_OPERATION = 'Match observations to subjects'
const MATCHING_RUBRIC = {
  ...RUBRIC,
  instructions: 'Match observations to the subjects identified in the assigned sources.',
}

const DETERMINISTIC_BINDING = {
  kind: 'deterministic' as const,
  engineVersion: 'fixture.keyed.v1',
  thresholdVersion: 'threshold.v1',
  thresholdPercent: 80 as const,
  transitionVersion: 'learn-v2.mastery-transition.v1' as const,
}

function makeProtocol(now = Date.now()) {
  return learnMeasurementProtocolSchema.parse({
    version: 'synthetic.m4-06b-protocol.v1',
    epoch: 'synthetic.m4-06b-epoch.v1',
    baselineSha: 'c'.repeat(40),
    cohortVersion: 'synthetic.m4-06b-cohort.v1',
    schedulingPolicyVersion: 'synthetic.calendar.v1',
    enrollmentStartAt: now - 1000,
    enrollmentEndAt: now + 86_400_000,
    flows: ['v2_today', 'v2_canvas'],
    anchorKind: 'enrollment',
    coldWindowMs: 3_600_000,
    disambiguation: 'reject',
    replacementReasons: ['novel_item_unavailable', 'evidence_unavailable', 'contaminated', 'abandoned'],
    windows: [7, 30].map(horizonDays => ({
      horizonDays,
      dueMinute: 0,
      openDayOffset: 0,
      openMinute: 0,
      closeDayOffset: 1,
      closeMinute: 0,
    })),
    scoringBinding: DETERMINISTIC_BINDING,
  })
}

type KeyedFixtureOptions = {
  includeDeliveredOptions?: boolean
  customizeMembers?: (members: Array<Record<string, unknown>>) => void
  publish?: boolean
  modality?: 'keyed' | 'numeric'
}

async function setupKeyedFamily(options: KeyedFixtureOptions = {}) {
  vi.stubEnv('LEARN_V2_ENABLED', 'true')
  const includeDeliveredOptions = options.includeDeliveredOptions ?? true
  const modality = options.modality ?? 'keyed'
  const userId = OWNER.tokenIdentifier
  const t = convexTest(schema, modules)
  const owner = t.withIdentity(OWNER)
  const foreign = t.withIdentity(FOREIGN)
  await owner.mutation(api.users.upsertUser, {})
  await foreign.mutation(api.users.upsertUser, {})
  await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: userId, enabled: true })
  await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: FOREIGN.tokenIdentifier, enabled: true })

  const graph = await t.run(async ctx => {
    const now = Date.now()
    const folderId = await ctx.db.insert('folders', { userId, name: 'Biochemistry notes', documentCount: 0 })
    const learningVoidId = await ctx.db.insert('learningVoids', {
      userId,
      folderId,
      title: 'Enzyme kinetics',
      status: 'scheduled',
      revision: 2,
      createdAt: now,
      updatedAt: now,
    })
    const blueprintId = await ctx.db.insert('learnBlueprints', { userId, learningVoidId, revision: 1, createdAt: now })
    const blueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', {
      userId,
      learningVoidId,
      blueprintId,
      revision: 1,
      recordRevision: 1,
      status: 'accepted',
      acceptedAt: now,
      createdAt: now,
      updatedAt: now,
    })
    await ctx.db.patch(learningVoidId, { activeBlueprintRevisionId: blueprintRevisionId })
    const objectiveId = await ctx.db.insert('learnObjectives', {
      userId,
      blueprintRevisionId,
      order: 0,
      title: 'Explain thermal enzyme behavior',
      depth: 'working',
      assessmentContract: RUBRIC,
    })
    const studyPlanId = await ctx.db.insert('studyPlans', { userId, learningVoidId, revision: 1, createdAt: now })
    const studyPlanRevisionId = await ctx.db.insert('studyPlanRevisions', {
      userId,
      learningVoidId,
      studyPlanId,
      revision: 1,
      recordRevision: 1,
      blueprintRevisionId,
      blueprintRecordRevision: 1,
      status: 'accepted',
      acceptedAt: now,
      timezone: 'UTC',
      createdAt: now,
      updatedAt: now,
    })
    await ctx.db.patch(studyPlanId, { activeRevisionId: studyPlanRevisionId })
    const studySessionId = await ctx.db.insert('studySessions', {
      userId,
      studyPlanRevisionId,
      primaryObjectiveId: objectiveId,
      status: 'planned',
      revision: 1,
      scheduledStartAt: now,
    })
    const sourceUrl = 'https://enzyme-notes.example.invalid/v1'
    const sourceIdentityId = await ctx.db.insert('learnSourceIdentities', {
      userId,
      learningVoidId,
      origin: 'user_url',
      externalKey: 'enzyme-notes.v1',
      canonicalUrl: sourceUrl,
    })
    const sourceContentHash = await measurementDigest('Enzyme activity scales with temperature until thermal denaturation unfolds the active site.')
    const sourceSnapshotId = await ctx.db.insert('learnSourceSnapshots', {
      userId,
      learningVoidId,
      blueprintRevisionId,
      sourceIdentityId,
      revision: 1,
      recordRevision: 1,
      status: 'user_accepted',
      effectiveStatus: 'user_accepted',
      rightsStatus: 'permitted',
      conflictStatus: 'clear',
      privateLocator: sourceUrl,
      contentHash: sourceContentHash,
      sourceRevision: 'source.v1',
      createdAt: now,
    })
    const excerpt = 'Within the active thermal range, warming raises collision frequency; above the upper thermal limit, non-covalent active-site bonds unfold.'
    const sourceExcerptId = await ctx.db.insert('learnSourceExcerpts', {
      userId,
      sourceSnapshotId,
      locator: 'bio:sec-4.2',
      excerpt,
      rightsStatus: 'permitted',
    })
    await ctx.db.insert('learnObjectiveSources', { userId, objectiveId, sourceSnapshotId, coverage: 'strong' })
    const catalogId = await ctx.db.insert('learnAssessmentCatalogs', {
      userId,
      storageVersion: 'learn-v2.measurement-storage.v1',
      createdAt: now,
      catalogRevision: 1,
      instrumentationEpoch: 'synthetic.m4-06b-epoch.v1',
      historyCompleteness: 'prospective_complete',
      historyBasisVersion: 'synthetic.history.v1',
      historyCoverageWatermark: 'synthetic.coverage.v1',
      measurementCapability: { enabled: true },
    })
    const supportPin = {
      sourceSnapshotId,
      sourceSnapshotRevision: 1,
      sourceRecordRevision: 1,
      sourceContentHash,
      sourceRevision: 'source.v1',
      sourceExcerptId,
      excerptDigest: await measurementDigest(excerpt),
      locatorDigest: await measurementDigest('bio:sec-4.2'),
      supportRevision: 1,
      rightsStatus: 'permitted' as const,
      accessStatus: 'available' as const,
      conflictStatus: 'none' as const,
      entailment: 'entailed' as const,
      verifierVersion: 'fixture.verifier.v1',
      verifierModel: 'deterministic-fixture',
    }
    return {
      learningVoidId,
      blueprintRevisionId,
      objectiveId,
      studyPlanId,
      studyPlanRevisionId,
      studySessionId,
      sourceIdentityId,
      sourceSnapshotId,
      sourceExcerptId,
      catalogId,
      support: { ...supportPin, supportDigest: await measurementDigest(supportPin) },
    }
  })

  const formSpecs = [
    {
      formLabel: 'A' as const,
      prompt: 'Form A: At 80 C, Enzyme A speeds up while Enzyme B drops near zero. Which explanation fits best?',
      stimulus: 'Assay A: Enzyme A active up to 85 C; Enzyme B active near 37 C.',
      correctOptionId: 'opt_form_a_denature',
      distractorOptionId: 'opt_form_a_substrate',
      expectedDeliveredOptions: [
        { optionId: 'srv_opt_1', text: 'Warming boosts collisions for both, while Enzyme B loses its folded active site at 80 C.' },
        { optionId: 'srv_opt_2', text: 'Enzyme B depletes all substrate before the 80 C trial begins.' },
        { optionId: 'srv_opt_3', text: 'Covalent peptide bonds in Enzyme B hydrolyze instantaneously at 80 C.' },
      ] satisfies LearnDeliveredOption[],
      deliveredOptions: [
        { optionId: 'opt_form_a_denature', text: 'Warming boosts collisions for both, while Enzyme B loses its folded active site at 80 C.' },
        { optionId: 'opt_form_a_substrate', text: 'Enzyme B depletes all substrate before the 80 C trial begins.' },
        { optionId: 'opt_form_a_peptide', text: 'Covalent peptide bonds in Enzyme B hydrolyze instantaneously at 80 C.' },
      ] satisfies LearnDeliveredOption[],
      referenceSolution: 'PRIVATE-SOLUTION-FORM-A: Enzyme B unfolds non-covalently past 37 C.',
      derivation: 'PRIVATE-DERIVATION-FORM-A: Compare 85 C and 37 C thermal ceilings against 80 C.',
    },
    {
      formLabel: 'B' as const,
      prompt: 'Form B: Heating a cold-adapted catalyst from 10 C to 55 C halts product formation. What changed?',
      stimulus: 'Assay B: Cold-water catalyst optimal near 12 C; thermophile catalyst optimal near 65 C.',
      correctOptionId: 'opt_form_b_unfold',
      distractorOptionId: 'opt_form_b_viscosity',
      expectedDeliveredOptions: [
        { optionId: 'srv_opt_1', text: 'Its three-dimensional active-site geometry disrupted above its thermal tolerance.' },
        { optionId: 'srv_opt_2', text: 'Water became too viscous at 55 C for substrates to diffuse.' },
        { optionId: 'srv_opt_3', text: 'Hydrogen bonds froze the substrate inside the active pocket.' },
      ] satisfies LearnDeliveredOption[],
      deliveredOptions: [
        { optionId: 'opt_form_b_unfold', text: 'Its three-dimensional active-site geometry disrupted above its thermal tolerance.' },
        { optionId: 'opt_form_b_viscosity', text: 'Water became too viscous at 55 C for substrates to diffuse.' },
        { optionId: 'opt_form_b_freezing', text: 'Hydrogen bonds froze the substrate inside the active pocket.' },
      ] satisfies LearnDeliveredOption[],
      referenceSolution: 'PRIVATE-SOLUTION-FORM-B: Cold-adapted enzyme denatures at 55 C.',
      derivation: 'PRIVATE-DERIVATION-FORM-B: 55 C exceeds the 12 C active limit for the cold enzyme.',
    },
    {
      formLabel: 'C' as const,
      prompt: 'Form C: Why does a desert bacterium enzyme remain active at 70 C when a yeast enzyme stalls?',
      stimulus: 'Assay C: Desert strain peak 72 C; yeast strain peak 35 C.',
      correctOptionId: 'opt_form_c_stability',
      distractorOptionId: 'opt_form_c_evaporation',
      expectedDeliveredOptions: [
        { optionId: 'srv_opt_1', text: 'The desert enzyme retains its folded active conformation at 70 C while the yeast enzyme unfolds.' },
        { optionId: 'srv_opt_2', text: 'Substrate molecules evaporate selectively around yeast enzymes.' },
        { optionId: 'srv_opt_3', text: 'Yeast enzymes lose molecular mass as temperature increases.' },
      ] satisfies LearnDeliveredOption[],
      deliveredOptions: [
        { optionId: 'opt_form_c_stability', text: 'The desert enzyme retains its folded active conformation at 70 C while the yeast enzyme unfolds.' },
        { optionId: 'opt_form_c_evaporation', text: 'Substrate molecules evaporate selectively around yeast enzymes.' },
        { optionId: 'opt_form_c_mass', text: 'Yeast enzymes lose molecular mass as temperature increases.' },
      ] satisfies LearnDeliveredOption[],
      referenceSolution: 'PRIVATE-SOLUTION-FORM-C: Yeast catalyst unfolds past 35 C.',
      derivation: 'PRIVATE-DERIVATION-FORM-C: Compare desert 72 C and yeast 35 C stability bounds.',
    },
  ]

  const members: Array<Record<string, unknown>> = formSpecs.map((spec, index) => ({
    formLabel: spec.formLabel,
    reserve: false,
    prompt: spec.prompt,
    declaredStimulus: spec.stimulus,
    responseSpec: modality === 'numeric'
      ? { kind: 'numeric', version: 'response.v1', unit: 'mmol/L' }
      : { kind: 'keyed', version: 'response.v1', maxSelections: 1 },
    ...(includeDeliveredOptions ? { deliveredOptions: spec.deliveredOptions } : {}),
    privateScoring: modality === 'numeric'
      ? { kind: 'numeric', expected: index + 4, unit: 'mmol/L', absoluteTolerance: 0, relativeTolerance: 0, normalizationVersion: 'normalize.v1' }
      : { kind: 'keyed', acceptedSets: [[spec.correctOptionId]], normalizationVersion: 'normalize.v1' },
    referenceSolution: spec.referenceSolution,
    derivation: spec.derivation,
    scoringBinding: DETERMINISTIC_BINDING,
    claims: (['stimulus', 'key', 'solution'] as const).map((part, order) => ({
      order,
      part,
      claim: `${part} is grounded in thermal enzyme kinetics.`,
      revision: 1,
      supports: [graph.support],
    })),
  }))

  options.customizeMembers?.(members)

  vi.spyOn(measurementItemAdapters, 'generate').mockResolvedValue({
    generatorVersion: 'fixture.keyed-gen.v1',
    members,
  })
  vi.spyOn(measurementItemAdapters, 'sourceKey').mockImplementation(async ({ member }) => ({
    decision: 'pass',
    coverage: 'complete',
    coveredParts: member.claims.map(claim => claim.part),
  }))
  vi.spyOn(measurementItemAdapters, 'compare').mockResolvedValue({ decision: 'pass', coverage: 'complete' })
  vi.spyOn(measurementItemAdapters, 'equivalence').mockResolvedValue({ decision: 'pass', coverage: 'complete' })
  vi.spyOn(measurementItemAdapters, 'harness').mockImplementation(async ({ itemDigest, scoringDigest, sourceKeyDigest }) => ({
    version: MEASUREMENT_HARNESS_VERSION,
    evidenceStatus: 'offline_contract_only',
    artifactDigest: await measurementDigest({ itemDigest, scoringDigest, sourceKeyDigest }),
    itemDigest,
    scoringDigest,
    sourceKeyDigest,
    checks: { sourceKeyProof: true, wrong: true, partial: true, injection: true, scorer: true },
  }))

  const descriptor = {
    operation: 'Select thermal mechanism',
    contentCoverage: 'Thermal enzyme kinetics',
    transferDemand: 'Novel temperature pairing',
    responseModality: modality,
    scoreScale: 'percent_0_100',
    criteriaDigest: await measurementDigest({ kind: modality }),
    thresholdVersion: 'threshold.v1',
    rationale: 'Comparable keyed forms with distinct surface options.',
    difficultyPrior: 'Provisional fixture.',
  }

  const begun = await t.mutation(commands.beginFamilyGeneration, {
    tokenIdentifier: userId,
    studySessionId: graph.studySessionId,
    expectedSessionRevision: 1,
    familyKey: 'm4-06b.keyed-family.v1',
    revision: 1,
    coreFormCount: 3,
    equivalenceVersion: 'equivalence.v1',
    equivalenceDescriptorJson: JSON.stringify(descriptor),
    idempotencyKey: 'm4-06b-family-gen-001',
  })
  if (!begun.leaseToken) throw new Error('Expected active generation lease')
  const leaseArgs = {
    tokenIdentifier: userId,
    jobId: begun.jobId,
    leaseToken: begun.leaseToken,
    expectedRevision: begun.revision,
  }

  const staged = await t.mutation(commands.generateFamilyCandidates, leaseArgs)
  let validated: unknown = null
  let published: unknown = null
  if ('revision' in staged) {
    validated = await t.mutation(commands.validateFamily, { ...leaseArgs, expectedRevision: staged.revision })
    if (options.publish !== false && validated && typeof validated === 'object' && 'status' in validated && validated.status === 'validated' && 'revision' in validated) {
      published = await t.mutation(commands.publishFamily, { ...leaseArgs, expectedRevision: validated.revision as number })
    }
  }

  return { t, owner, foreign, graph, begun, formSpecs, staged, validated, published }
}

async function enrollAndGrantColdOpportunity(f: Awaited<ReturnType<typeof setupKeyedFamily>>) {
  const enrolled = await f.owner.mutation(measurement.enrollProspect, {
    studySessionId: f.graph.studySessionId,
    familyId: f.begun.familyId,
    entryPoint: 'today',
  })
  if (!enrolled.assignmentId || enrolled.status !== 'admitted') {
    throw new Error(`Expected admitted enrollment: ${JSON.stringify(enrolled)}`)
  }
  const opportunity = await f.t.run(ctx =>
    ctx.db.query('learnAssessmentOpportunities')
      .withIndex('by_userId_and_assignmentId_and_horizonDays', q =>
        q.eq('userId', OWNER.tokenIdentifier).eq('assignmentId', enrolled.assignmentId!).eq('horizonDays', undefined))
      .unique(),
  )
  if (!opportunity || opportunity.assessmentPins.kind !== 'measurement') {
    throw new Error('Expected measurement cold opportunity')
  }
  const reference = { version: LEARN_V2_PUBLIC_API_VERSION, assessmentOpportunityId: opportunity._id }
  const granted = await f.owner.mutation(api.learnV2Assessments.grantAssessmentDelivery, {
    ...reference,
    expectedRevision: opportunity.revision,
    idempotencyKey: 'm4_06b_grant_cold_0001',
  })
  expect(granted).toMatchObject({ status: 'granted', phase: 'test_open', revision: 2 })
  const item = (await f.t.run(ctx => ctx.db.get(opportunity.assessmentPins.kind === 'measurement'
    ? opportunity.assessmentPins.itemPins.itemId
    : ('' as Id<'learnMeasurementItems'>))))!
  const matchingForm = f.formSpecs.find(form => form.formLabel === item.formLabel)!
  return { enrolled, opportunity, reference, granted, item, matchingForm }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(Date.parse('2027-03-07T15:00:00Z'))
  policy.delivery = false
  policy.enrollment = true
  policy.responses = true
  policy.scoring = true
  policy.protocol = makeProtocol()
  phaseFFlags.enabled = false
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  vi.useRealTimers()
})

describe('M4-06B Phase F keyed deliveredOptions backend projection', () => {
  test('publishes keyed family with distinct deliveredOptions per form, binds promptDigest, and projects allowlisted options through getAssessment and getAssessmentDelivery', async () => {
    const f = await setupKeyedFamily({ includeDeliveredOptions: true })
    expect(f.published).toMatchObject({ status: 'published' })

    const items = await f.t.run(ctx =>
      ctx.db.query('learnMeasurementItems')
        .withIndex('by_userId_and_familyId_and_familyRevision_and_formLabel', q =>
          q.eq('userId', OWNER.tokenIdentifier).eq('familyId', f.begun.familyId))
        .take(7),
    )
    expect(items).toHaveLength(3)
    // Distinct deliveredOptions text across forms A/B/C with neutral server-issued srv_opt_* IDs
    const optionTextSets = items.map(item => item.deliveredOptions?.map(o => o.text))
    expect(new Set(optionTextSets.map(set => JSON.stringify(set))).size).toBe(3)
    for (const item of items) {
      expect(item.deliveredOptions?.map(o => o.optionId)).toEqual(['srv_opt_1', 'srv_opt_2', 'srv_opt_3'])
      const legacyDigest = await measurementDigest({
        prompt: item.prompt!,
        declaredStimulus: item.declaredStimulus ?? null,
        responseSpec: item.responseSpec,
      })
      const boundDigest = await measurementDigest(measurementPromptDigestPayload({
        prompt: item.prompt!,
        declaredStimulus: item.declaredStimulus ?? null,
        responseSpec: item.responseSpec,
        deliveredOptions: item.deliveredOptions,
      }))
      expect(item.promptDigest).toBe(boundDigest)
      expect(item.promptDigest).not.toBe(legacyDigest)
    }

    const { reference, matchingForm, item } = await enrollAndGrantColdOpportunity(f)

    // Registered getAssessment returns exact allowlisted server-issued deliveredOptions with zero Standard #20 leaks
    const delivered = await f.owner.query(api.learnV2Assessments.getAssessment, reference)
    expect(delivered).toMatchObject({
      status: 'delivered',
      version: LEARN_V2_ASSESSMENT_DISCLOSURE_VERSION,
      phase: 'test_open',
      responseSpec: { kind: 'keyed', version: 'response.v1', maxSelections: 1 },
      deliveredOptions: matchingForm.expectedDeliveredOptions,
    })
    if (delivered.status !== 'delivered') throw new Error('Expected delivered assessment')
    for (const option of delivered.deliveredOptions ?? []) {
      expect(Object.keys(option).sort()).toEqual(['optionId', 'text'])
    }
    const serialized = JSON.stringify(delivered)
    for (const forbidden of [
      matchingForm.correctOptionId,
      matchingForm.distractorOptionId,
      'PRIVATE-SOLUTION',
      'PRIVATE-DERIVATION',
      'PRIVATE-ORDINARY-RUBRIC',
      'acceptedSets',
      'referenceSolution',
      'derivation',
      'privateScoring',
      'isCorrect',
    ]) {
      expect(serialized).not.toContain(forbidden)
    }

    // Registered getAssessmentDelivery mutation returns the exact same allowlisted deliveredOptions
    const deliveryMutation = await f.owner.mutation(api.learnV2Assessments.getAssessmentDelivery, {
      ...reference,
      idempotencyKey: 'm4_06b_delivery_read_0001',
    })
    expect(deliveryMutation).toMatchObject({
      admission: { status: 'ordinary' },
      value: {
        status: 'delivered',
        deliveredOptions: matchingForm.expectedDeliveredOptions,
      },
    })

    // Cross-user isolation: foreign learner cannot read the owner's delivered keyed options
    await expect(f.foreign.query(api.learnV2Assessments.getAssessment, reference)).rejects.toThrow()

    // Owner data export omits unseen item prompts/options and private scoring
    const authorizationId = await authorizeExport(f.owner)
    const exportedItems = await f.owner.query(api.dataExport.getUserDataPage, {
      authorizationId,
      collection: 'learnMeasurementItems',
      paginationOpts: { cursor: null, numItems: 8 },
    })
    const exportedJson = JSON.stringify(exportedItems)
    expect(exportedJson).not.toContain('deliveredOptions')
    expect(exportedJson).not.toContain(matchingForm.correctOptionId)
    expect(exportedJson).not.toContain('PRIVATE-SOLUTION')

    // projectOwnerExport preserves deliveredOptions on delivered assessment while omitting private categories
    const ownerExport = projectOwnerExport({
      work: {
        submissionId: 'resp_export_01',
        acceptedAt: Date.now(),
        assistanceSnapshot: {
          policyVersion: LEARN_V2_ASSISTANCE_POLICY_VERSION,
          state: 'unassisted',
          assistanceRevision: 0,
          substantiveHintUsedAt: null,
          answerRevealedAt: null,
          priorExposure: 'prospectively_unexposed',
          outsideHelp: 'not_reported',
          pasteObserved: false,
          focusLossObserved: false,
          instrumentationVersion: 'inst.v1',
          instrumentationProvenance: 'client.v1',
        },
        validitySnapshot: {
          policyVersion: LEARN_V2_VALIDITY_POLICY_VERSION,
          status: 'valid',
          measurementEligible: true,
          masteryEligible: false,
          exclusionReasons: [],
        },
        currentEligibility: 'eligible',
        body: { bodyAvailability: 'available', payload: { kind: 'keyed', keys: ['srv_opt_1'] } },
        result: null,
      },
      assessment: {
        ...delivered,
        projectionDigest: item.promptDigest,
        privateScoring: { kind: 'keyed', acceptedSets: [['srv_opt_1']] },
      },
      context: {
        version: LEARN_V2_ASSESSMENT_DISCLOSURE_VERSION,
        owned: true,
        accessAvailable: true,
        evidenceAvailable: true,
        pinsMatch: true,
        lifecycle: {
          version: 'learn-v2.delayed-check.v1',
          assessmentOpportunityId: delivered.assessmentOpportunityId,
          revision: 2,
          purpose: { kind: 'measurement_cold', assignmentId: 'assign_01' as Id<'learnMeasurementAssignments'>, protocolVersion: 'protocol.v1' },
          phase: 'test_open',
          deliveryGrantId: delivered.deliveryGrantId,
          submissionId: null,
          authoritativeAttemptId: null,
          acceptedAt: null,
          checkSequence: 0,
        },
        grant: {
          policyVersion: LEARN_V2_ASSESSMENT_DISCLOSURE_VERSION,
          deliveryGrantId: delivered.deliveryGrantId,
          assessmentOpportunityId: delivered.assessmentOpportunityId,
          identity: delivered.identity,
          projectionDigest: item.promptDigest,
          grantedAt: Date.now() - 1000,
          status: 'granted',
        },
      },
      bodyDisclosureAllowed: true,
      resultDisclosureAllowed: false,
    })
    expect(ownerExport.assessment).toMatchObject({ status: 'delivered', deliveredOptions: matchingForm.expectedDeliveredOptions })
    expect(ownerExport.omittedCategories).toEqual(['private_scoring', 'unseen_forms', 'private_evidence', 'provider_payloads'])
    expect(JSON.stringify(ownerExport)).not.toContain('acceptedSets')
  })

  test('fails closed when deliveredOptions are tampered, removed, or injected after publication', async () => {
    const f = await setupKeyedFamily({ includeDeliveredOptions: true })
    const { reference, item, matchingForm } = await enrollAndGrantColdOpportunity(f)

    // 1. Tamper option text -> promptDigest mismatch -> measurementPromptMatches & delivery fail closed
    await f.t.run(ctx => ctx.db.patch(item._id, {
      deliveredOptions: matchingForm.expectedDeliveredOptions.map((opt, idx) =>
        idx === 0 ? { ...opt, text: 'Tampered option wording' } : opt,
      ),
    }))
    expect(await f.t.run(async ctx => measurementPromptMatches((await ctx.db.get(item._id))!, item.promptDigest))).toBe(false)
    expect(await f.owner.query(api.learnV2Assessments.getAssessment, reference)).toMatchObject({
      status: 'unavailable',
      reasonCodes: ['evidence_unavailable'],
    })
    const tamperedMutation = await f.owner.mutation(api.learnV2Assessments.getAssessmentDelivery, {
      ...reference,
      idempotencyKey: 'm4_06b_tampered_opt_001',
    })
    expect(tamperedMutation.value).toMatchObject({ status: 'unavailable' })

    // 2. Remove deliveredOptions entirely -> digest mismatch fails closed
    await f.t.run(ctx => ctx.db.patch(item._id, { deliveredOptions: undefined }))
    expect(await f.t.run(async ctx => measurementPromptMatches((await ctx.db.get(item._id))!, item.promptDigest))).toBe(false)
    expect(await f.owner.query(api.learnV2Assessments.getAssessment, reference)).toMatchObject({
      status: 'unavailable',
    })

    // 3. Restore exact server-issued deliveredOptions -> recovers cleanly
    await f.t.run(ctx => ctx.db.patch(item._id, { deliveredOptions: matchingForm.expectedDeliveredOptions }))
    expect(await f.owner.query(api.learnV2Assessments.getAssessment, reference)).toMatchObject({
      status: 'delivered',
      deliveredOptions: matchingForm.expectedDeliveredOptions,
    })
  })

  test('preserves exact legacy promptDigest and delivery parity for legacy keyed items without deliveredOptions', async () => {
    const f = await setupKeyedFamily({ includeDeliveredOptions: false })
    expect(f.published).toMatchObject({ status: 'published' })

    const { reference, item } = await enrollAndGrantColdOpportunity(f)
    expect(item.deliveredOptions).toBeUndefined()
    const exactLegacyDigest = await measurementDigest({
      prompt: item.prompt!,
      declaredStimulus: item.declaredStimulus ?? null,
      responseSpec: item.responseSpec,
    })
    expect(item.promptDigest).toBe(exactLegacyDigest)

    const delivered = await f.owner.query(api.learnV2Assessments.getAssessment, reference)
    expect(delivered).toMatchObject({
      status: 'delivered',
      responseSpec: { kind: 'keyed', version: 'response.v1', maxSelections: 1 },
    })
    expect(delivered).not.toHaveProperty('deliveredOptions')

    // Injecting deliveredOptions onto a legacy keyed item MUST fail closed (digest mismatch)
    await f.t.run(ctx => ctx.db.patch(item._id, {
      deliveredOptions: [
        { optionId: 'injected_a', text: 'Injected option A' },
        { optionId: 'injected_b', text: 'Injected option B' },
      ],
    }))
    expect(await f.owner.query(api.learnV2Assessments.getAssessment, reference)).toMatchObject({
      status: 'unavailable',
    })
  })

  test.each([
    ['rubric_description_echo', (members: Array<Record<string, unknown>>) => {
      const opts = members[0]!.deliveredOptions as LearnDeliveredOption[]
      opts[0] = { ...opts[0]!, text: 'Demonstrates PRIVATE-ORDINARY-RUBRIC-CRITERION clearly.' }
    }],
    ['reference_solution_echo', (members: Array<Record<string, unknown>>) => {
      const opts = members[0]!.deliveredOptions as LearnDeliveredOption[]
      opts[0] = { ...opts[0]!, text: 'PRIVATE-SOLUTION-FORM-A: Enzyme B unfolds non-covalently past 37 C.' }
    }],
    ['derivation_split_across_options', (members: Array<Record<string, unknown>>) => {
      const opts = members[0]!.deliveredOptions as LearnDeliveredOption[]
      opts[0] = { ...opts[0]!, text: 'PRIVATE-DERIVATION-FORM-A: Compare 85 C' }
      opts[1] = { ...opts[1]!, text: 'and 37 C thermal ceilings against 80 C.' }
    }],
    ['private_scoring_metadata_leak', (members: Array<Record<string, unknown>>) => {
      const opts = members[0]!.deliveredOptions as LearnDeliveredOption[]
      opts[0] = { ...opts[0]!, text: 'This choice is in acceptedSets for grading.' }
    }],
    ['unknown_accepted_option_id', (members: Array<Record<string, unknown>>) => {
      members[0]!.privateScoring = { kind: 'keyed', acceptedSets: [['opt_not_delivered']], normalizationVersion: 'normalize.v1' }
    }],
    ['mixed_delivered_options_family', (members: Array<Record<string, unknown>>) => {
      delete members[1]!.deliveredOptions
    }],
  ])('quarantines publication fail-closed on Standard #20 / contract violation: %s', async (_name, mutate) => {
    const f = await setupKeyedFamily({ includeDeliveredOptions: true, customizeMembers: mutate })
    expect(f.published).toBeNull()
    const family = await f.t.run(ctx => ctx.db.get(f.begun.familyId))
    expect(family?.status).toBe('quarantined')
  })

  test('rejects deliveredOptions on non-keyed numeric items at publication and fails closed at delivery if mutated in DB', async () => {
    // Publication rejects deliveredOptions on numeric item
    const rejected = await setupKeyedFamily({
      modality: 'numeric',
      includeDeliveredOptions: true,
    })
    expect(rejected.published).toBeNull()
    expect((await rejected.t.run(ctx => ctx.db.get(rejected.begun.familyId)))?.status).toBe('quarantined')

    // Valid numeric item fails closed if deliveredOptions is manually patched in DB
    const valid = await setupKeyedFamily({ modality: 'numeric', includeDeliveredOptions: false })
    expect(valid.published).toMatchObject({ status: 'published' })
    const { reference, item } = await enrollAndGrantColdOpportunity(valid)
    await valid.t.run(ctx => ctx.db.patch(item._id, {
      deliveredOptions: [{ optionId: 'bad_a', text: 'A' }, { optionId: 'bad_b', text: 'B' }],
    }))
    expect(await valid.owner.query(api.learnV2Assessments.getAssessment, reference)).toMatchObject({
      status: 'unavailable',
    })
  })

  test('fails closed at delivery projection when a published item echoes private derivation after objective/spec tampering', async () => {
    const f = await setupKeyedFamily({ includeDeliveredOptions: true })
    const { reference, item } = await enrollAndGrantColdOpportunity(f)
    // Even if DB spec were mutated to echo option text in derivation (preserving promptDigest), delivery fails closed!
    await f.t.run(ctx => ctx.db.patch(item.scoringSpecId!, {
      derivation: item.deliveredOptions![0]!.text,
    }))
    expect(await f.owner.query(api.learnV2Assessments.getAssessment, reference)).toMatchObject({
      status: 'unavailable',
    })
  })

  test('rejects unknown optionId pre-seal, accepts delivered optionId, and deterministically scores pass (100) and needs_review (0)', async () => {
    // Pass path
    const fPass = await setupKeyedFamily({ includeDeliveredOptions: true })
    const passCtx = await enrollAndGrantColdOpportunity(fPass)

    // Unknown optionId not in deliveredOptions MUST be rejected as invalid_payload before sealing
    const rejectedUnknown = await fPass.owner.mutation(api.learnV2Mastery.acceptMasterySubmission, {
      submission: {
        version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
        idempotencyKey: 'm4_06b_unknown_opt_001',
        response: {
          target: { assessmentOpportunityId: passCtx.opportunity._id },
          expectedRevision: 2,
          payload: { kind: 'keyed', keys: ['forged_option_id'] },
        },
      },
    })
    expect(rejectedUnknown).toEqual({
      kind: 'rejected',
      version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
      reasonCode: 'invalid_payload',
    })

    // Valid accepted optionId seals and deterministically scores 100% pass
    const acceptedPass = await fPass.owner.mutation(api.learnV2Mastery.acceptMasterySubmission, {
      submission: {
        version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
        idempotencyKey: 'm4_06b_accept_pass_001',
        response: {
          target: { assessmentOpportunityId: passCtx.opportunity._id },
          expectedRevision: 2,
          payload: { kind: 'keyed', keys: ['srv_opt_1'] },
        },
      },
    })
    expect(acceptedPass).toMatchObject({ kind: 'accepted', phase: 'submitted_sealed' })
    if (acceptedPass.kind !== 'accepted') throw new Error('Expected accepted pass submission')

    const scoredPass = await fPass.owner.action(api.learnV2Mastery.scoreMasterySubmission, {
      version: LEARN_V2_PUBLIC_API_VERSION,
      submissionId: acceptedPass.submissionId,
      idempotencyKey: 'm4_06b_score_pass_001',
    })
    expect(scoredPass).toMatchObject({
      status: 'scored',
      submissionId: acceptedPass.submissionId,
      result: {
        scorePercent: 100,
        thresholdPercent: 80,
        feedbackCodes: ['pass'],
      },
    })

    // Needs-review (distractor) path
    const fFail = await setupKeyedFamily({ includeDeliveredOptions: true })
    const failCtx = await enrollAndGrantColdOpportunity(fFail)
    const acceptedDistractor = await fFail.owner.mutation(api.learnV2Mastery.acceptMasterySubmission, {
      submission: {
        version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
        idempotencyKey: 'm4_06b_accept_fail_001',
        response: {
          target: { assessmentOpportunityId: failCtx.opportunity._id },
          expectedRevision: 2,
          payload: { kind: 'keyed', keys: ['srv_opt_2'] },
        },
      },
    })
    expect(acceptedDistractor).toMatchObject({ kind: 'accepted', phase: 'submitted_sealed' })
    if (acceptedDistractor.kind !== 'accepted') throw new Error('Expected accepted distractor submission')

    const scoredDistractor = await fFail.owner.action(api.learnV2Mastery.scoreMasterySubmission, {
      version: LEARN_V2_PUBLIC_API_VERSION,
      submissionId: acceptedDistractor.submissionId,
      idempotencyKey: 'm4_06b_score_fail_001',
    })
    expect(scoredDistractor).toMatchObject({
      status: 'scored',
      submissionId: acceptedDistractor.submissionId,
      result: {
        scorePercent: 0,
        thresholdPercent: 80,
        feedbackCodes: ['needs_review'],
      },
    })
  })

  test('source withdrawal scrubs deliveredOptions on purge and fails delivery closed (G-01)', async () => {
    const f = await setupKeyedFamily({ includeDeliveredOptions: true })
    const { reference, item } = await enrollAndGrantColdOpportunity(f)
    expect(item.deliveredOptions).toHaveLength(3)

    await f.t.run(ctx => invalidateMeasurementSourceBatch(ctx, OWNER.tokenIdentifier, {
      kind: 'snapshot',
      id: f.graph.sourceSnapshotId,
    }))
    const purgedItem = await f.t.run(ctx => ctx.db.get(item._id))
    expect(purgedItem?.evidenceStatus).toBe('evidence_unavailable')
    expect(purgedItem?.prompt).toBeUndefined()
    expect(purgedItem?.declaredStimulus).toBeUndefined()
    expect(purgedItem?.deliveredOptions).toBeUndefined()

    expect(await f.owner.query(api.learnV2Assessments.getAssessment, reference)).toMatchObject({
      status: 'unavailable',
      reasonCodes: ['evidence_unavailable'],
    })
  })

  test('capability-off parity returns exact disabled contract with zero drift (G-04)', async () => {
    const f = await setupKeyedFamily({ includeDeliveredOptions: true })
    const { reference } = await enrollAndGrantColdOpportunity(f)

    policy.enrollment = false
    policy.responses = false
    policy.scoring = false

    expect(await f.owner.query(api.learnV2Assessments.getAssessment, reference)).toEqual({
      version: LEARN_V2_PUBLIC_API_VERSION,
      status: 'disabled',
      reasonCodes: ['disabled'],
    })
    expect(await f.owner.mutation(api.learnV2Assessments.getAssessmentDelivery, {
      ...reference,
      idempotencyKey: 'm4_06b_off_parity_001',
    })).toEqual({
      admission: { version: 'learn-v2.help-admission.v1', status: 'ordinary' },
      value: {
        version: LEARN_V2_PUBLIC_API_VERSION,
        status: 'disabled',
        reasonCodes: ['disabled'],
      },
    })
  })

  test('server-issues neutral srv_opt_* IDs so provider correctness labels never reach learners while scoring stays accurate (G-03 / #20)', async () => {
    const f = await setupKeyedFamily({
      includeDeliveredOptions: true,
      customizeMembers: (members) => {
        for (const member of members) {
          const opts = member.deliveredOptions as LearnDeliveredOption[]
          member.deliveredOptions = [
            { optionId: 'correct', text: opts[0]!.text },
            { optionId: 'distractor', text: opts[1]!.text },
            { optionId: 'wrong_choice', text: opts[2]!.text },
          ]
          member.privateScoring = {
            kind: 'keyed',
            acceptedSets: [['correct']],
            normalizationVersion: 'normalize.v1',
          }
        }
      },
    })
    expect(f.published).toMatchObject({ status: 'published' })

    const { reference, opportunity, item } = await enrollAndGrantColdOpportunity(f)
    const delivered = await f.owner.query(api.learnV2Assessments.getAssessment, reference)
    expect(delivered).toMatchObject({ status: 'delivered' })
    if (delivered.status !== 'delivered') throw new Error('Expected delivered assessment')
    expect(delivered.deliveredOptions?.map(o => o.optionId)).toEqual(['srv_opt_1', 'srv_opt_2', 'srv_opt_3'])
    const deliveredJson = JSON.stringify(delivered)
    expect(deliveredJson).not.toContain('"correct"')
    expect(deliveredJson).not.toContain('distractor')
    expect(deliveredJson).not.toContain('wrong_choice')

    const deliveryMut = await f.owner.mutation(api.learnV2Assessments.getAssessmentDelivery, {
      ...reference,
      idempotencyKey: 'm4_06b_srv_opt_neutral_001',
    })
    expect(deliveryMut.value).toMatchObject({ status: 'delivered' })
    expect(JSON.stringify(deliveryMut.value)).not.toContain('"correct"')
    expect(JSON.stringify(deliveryMut.value)).not.toContain('distractor')

    // Old provider ID 'correct' is rejected pre-seal; neutral 'srv_opt_1' seals and scores 100% pass
    const rejectedProviderId = await f.owner.mutation(api.learnV2Mastery.acceptMasterySubmission, {
      submission: {
        version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
        idempotencyKey: 'm4_06b_reject_provider_id_001',
        response: {
          target: { assessmentOpportunityId: opportunity._id },
          expectedRevision: 2,
          payload: { kind: 'keyed', keys: ['correct'] },
        },
      },
    })
    expect(rejectedProviderId).toMatchObject({ kind: 'rejected', reasonCode: 'invalid_payload' })

    const acceptedNeutral = await f.owner.mutation(api.learnV2Mastery.acceptMasterySubmission, {
      submission: {
        version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
        idempotencyKey: 'm4_06b_accept_neutral_001',
        response: {
          target: { assessmentOpportunityId: opportunity._id },
          expectedRevision: 2,
          payload: { kind: 'keyed', keys: ['srv_opt_1'] },
        },
      },
    })
    expect(acceptedNeutral).toMatchObject({ kind: 'accepted', phase: 'submitted_sealed' })
    if (acceptedNeutral.kind !== 'accepted') throw new Error('Expected accepted neutral submission')

    const scored = await f.owner.action(api.learnV2Mastery.scoreMasterySubmission, {
      version: LEARN_V2_PUBLIC_API_VERSION,
      submissionId: acceptedNeutral.submissionId,
      idempotencyKey: 'm4_06b_score_neutral_001',
    })
    expect(scored).toMatchObject({
      status: 'scored',
      result: { scorePercent: 100, feedbackCodes: ['pass'] },
    })

    // Direct DB tampering with non-server-issued 'correct' optionId + recomputed digests MUST still fail closed at delivery
    const fBypass = await setupKeyedFamily({ includeDeliveredOptions: true })
    const bypassCtx = await enrollAndGrantColdOpportunity(fBypass)
    const nonNeutralOptions: LearnDeliveredOption[] = [
      { optionId: 'correct', text: bypassCtx.matchingForm.expectedDeliveredOptions[0]!.text },
      { optionId: 'distractor', text: bypassCtx.matchingForm.expectedDeliveredOptions[1]!.text },
    ]
    const forgedPromptDigest = await measurementDigest(measurementPromptDigestPayload({
      prompt: bypassCtx.item.prompt!,
      declaredStimulus: bypassCtx.item.declaredStimulus ?? null,
      responseSpec: bypassCtx.item.responseSpec,
      deliveredOptions: nonNeutralOptions,
    }))
    await fBypass.t.run(async (ctx) => {
      const spec = (await ctx.db.get(bypassCtx.item.scoringSpecId!))!
      const forgedPayload = { kind: 'keyed' as const, acceptedSets: [['correct']], normalizationVersion: 'normalize.v1' }
      const forgedSpecDigest = await measurementDigest({
        payload: forgedPayload,
        referenceSolution: spec.referenceSolution,
        derivation: spec.derivation,
        scoringBinding: spec.scoringBinding,
      })
      await ctx.db.patch(spec._id, { payload: forgedPayload, digest: forgedSpecDigest })
      await ctx.db.patch(bypassCtx.item._id, {
        deliveredOptions: nonNeutralOptions,
        promptDigest: forgedPromptDigest,
        scoringSpecDigest: forgedSpecDigest,
      })
      if (bypassCtx.opportunity.assessmentPins.kind === 'measurement') {
        await ctx.db.patch(bypassCtx.opportunity._id, {
          assessmentPins: {
            kind: 'measurement',
            itemPins: {
              ...bypassCtx.opportunity.assessmentPins.itemPins,
              promptDigest: forgedPromptDigest,
              scoringSpecDigest: forgedSpecDigest,
            },
          },
        })
      }
      if (bypassCtx.opportunity.deliveryGrantId) {
        await ctx.db.patch(bypassCtx.opportunity.deliveryGrantId, { projectionDigest: forgedPromptDigest })
      }
    })
    expect(await fBypass.owner.query(api.learnV2Assessments.getAssessment, bypassCtx.reference)).toMatchObject({
      status: 'unavailable',
    })
    expect(item.deliveredOptions?.map(o => o.optionId)).toEqual(['srv_opt_1', 'srv_opt_2', 'srv_opt_3'])
  })

  test('M4 Exit Finding #4 + Astra P1 #1/#3/#4 regression: production keyed adapter builds neutral symmetric distinct-clause forms with ZERO stubs, fails closed on thin/withdrawn sources, and gates getToday learningVoidId strictly on Phase F', async () => {
    vi.stubEnv('LEARN_V2_ENABLED', 'true')
    // Real production default for HAS_M4_PHASE_F_CAPABILITIES must remain literal false.
    expect(phaseFFlags.actualHasPhaseF).toBe(false)
    // Assert ZERO test mocks on measurementItemAdapters!
    expect(vi.isMockFunction(measurementItemAdapters.generate)).toBe(false)
    expect(vi.isMockFunction(measurementItemAdapters.sourceKey)).toBe(false)
    expect(vi.isMockFunction(measurementItemAdapters.harness)).toBe(false)
    expect(vi.isMockFunction(measurementItemAdapters.compare)).toBe(false)
    expect(vi.isMockFunction(measurementItemAdapters.equivalence)).toBe(false)

    const userId = OWNER.tokenIdentifier
    const t = convexTest(schema, modules)
    const owner = t.withIdentity(OWNER)
    await owner.mutation(api.users.upsertUser, {})
    await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: userId, enabled: true })

    const now = Date.now()
    const richSources = [
      {
        externalKey: 'prod-enzyme-v2-1',
        url: 'https://enzyme-notes.example.invalid/production-keyed-v2/sec-1',
        locator: 'bio:sec-4.1',
        excerpt: 'Within the active thermal range, warming raises collision frequency between substrate and catalytic residues.',
      },
      {
        externalKey: 'prod-enzyme-v2-2',
        url: 'https://enzyme-notes.example.invalid/production-keyed-v2/sec-2',
        locator: 'bio:sec-4.2',
        excerpt: 'Above the upper thermal limit, non-covalent active-site bonds unfold into inactive conformations.',
      },
      {
        externalKey: 'prod-enzyme-v2-3',
        url: 'https://enzyme-notes.example.invalid/production-keyed-v2/sec-3',
        locator: 'bio:sec-4.3',
        excerpt: 'Competitive inhibitors bind directly to the active site and raise apparent Km without changing Vmax.',
      },
      {
        externalKey: 'prod-enzyme-v2-4',
        url: 'https://enzyme-notes.example.invalid/production-keyed-v2/sec-4',
        locator: 'bio:sec-4.4',
        excerpt: 'Allosteric effectors bind at regulatory sites and shift the enzyme between tense and relaxed states.',
      },
      {
        externalKey: 'prod-enzyme-v2-5',
        url: 'https://enzyme-notes.example.invalid/production-keyed-v2/sec-5',
        locator: 'bio:sec-4.5',
        excerpt: 'Buffer solutions resist rapid pH shifts by neutralizing added strong acids or bases.',
      },
    ] as const
    const sourceUrl = richSources[0].url

    const graph = await t.run(async (ctx) => {
      const folderId = await ctx.db.insert('folders', { userId, name: 'Production Keyed Notes', documentCount: 0 })
      const learningVoidId = await ctx.db.insert('learningVoids', {
        userId, folderId, title: 'Enzyme Kinetics Production', status: 'scheduled', revision: 2, createdAt: now, updatedAt: now,
      })
      const blueprintId = await ctx.db.insert('learnBlueprints', { userId, learningVoidId, revision: 1, createdAt: now })
      const blueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', {
        userId, learningVoidId, blueprintId, revision: 1, recordRevision: 1, status: 'accepted', acceptedAt: now, createdAt: now, updatedAt: now,
      })
      await ctx.db.patch(learningVoidId, { activeBlueprintRevisionId: blueprintRevisionId })
      const objectiveId = await ctx.db.insert('learnObjectives', {
        userId, blueprintRevisionId, order: 0, title: 'Thermal enzyme kinetics', depth: 'working', assessmentContract: MATCHING_RUBRIC,
      })
      const studyPlanId = await ctx.db.insert('studyPlans', { userId, learningVoidId, revision: 1, createdAt: now })
      const studyPlanRevisionId = await ctx.db.insert('studyPlanRevisions', {
        userId, learningVoidId, studyPlanId, revision: 1, recordRevision: 1, blueprintRevisionId, blueprintRecordRevision: 1,
        status: 'accepted', acceptedAt: now, timezone: 'UTC', createdAt: now, updatedAt: now,
      })
      await ctx.db.patch(studyPlanId, { activeRevisionId: studyPlanRevisionId })
      const studySessionId = await ctx.db.insert('studySessions', {
        userId, studyPlanRevisionId, primaryObjectiveId: objectiveId, status: 'planned', revision: 1, scheduledStartAt: now,
      })
      const sourceSnapshotIds: Id<'learnSourceSnapshots'>[] = []
      const sourceExcerptIds: Id<'learnSourceExcerpts'>[] = []
      for (const entry of richSources) {
        const sourceIdentityId = await ctx.db.insert('learnSourceIdentities', {
          userId, learningVoidId, origin: 'user_url', externalKey: entry.externalKey, canonicalUrl: entry.url,
        })
        const sourceContentHash = await measurementDigest(entry.excerpt)
        const sourceSnapshotId = await ctx.db.insert('learnSourceSnapshots', {
          userId, learningVoidId, blueprintRevisionId, sourceIdentityId, revision: 1, recordRevision: 1,
          status: 'user_accepted', effectiveStatus: 'user_accepted', rightsStatus: 'permitted', conflictStatus: 'clear',
          privateLocator: entry.url, contentHash: sourceContentHash, sourceRevision: 'source.v1', createdAt: now,
        })
        const excerptId = await ctx.db.insert('learnSourceExcerpts', {
          userId, sourceSnapshotId, locator: entry.locator, excerpt: entry.excerpt, rightsStatus: 'permitted',
        })
        await ctx.db.insert('learnObjectiveSources', { userId, objectiveId, sourceSnapshotId, coverage: 'strong' })
        sourceSnapshotIds.push(sourceSnapshotId)
        sourceExcerptIds.push(excerptId)
      }
      await ctx.db.insert('learnAssessmentCatalogs', {
        userId, storageVersion: 'learn-v2.measurement-storage.v1', createdAt: now, catalogRevision: 1,
        instrumentationEpoch: 'synthetic.m4-06b-epoch.v1', historyCompleteness: 'prospective_complete',
        historyBasisVersion: 'synthetic.history.v1', historyCoverageWatermark: 'synthetic.coverage.v1',
        measurementCapability: { enabled: true },
      })
      return {
        learningVoidId, blueprintRevisionId, objectiveId, studyPlanId, studyPlanRevisionId, studySessionId,
        sourceSnapshotId: sourceSnapshotIds[0]!, sourceExcerptId: sourceExcerptIds[0]!, sourceExcerptIds,
      }
    })

    const descriptor = {
      operation: MATCHING_OPERATION,
      contentCoverage: 'Thermal enzyme kinetics',
      transferDemand: 'Novel temperature pairing',
      responseModality: 'keyed',
      scoreScale: 'percent_0_100',
      criteriaDigest: await measurementDigest({ kind: 'keyed' }),
      thresholdVersion: 'threshold.v1',
      rationale: 'Production source-grounded keyed forms.',
      difficultyPrior: 'Provisional.',
    }

    // 1. Provision -> Generate -> Validate (live_validated!) -> Publish with ZERO adapter stubs!
    const begun = await t.mutation(commands.beginFamilyGeneration, {
      tokenIdentifier: userId, studySessionId: graph.studySessionId, expectedSessionRevision: 1,
      familyKey: 'm4-prod.keyed-family.v2', revision: 1, coreFormCount: 3, equivalenceVersion: 'equivalence.v1',
      equivalenceDescriptorJson: JSON.stringify(descriptor), idempotencyKey: 'm4-prod-keyed-gen-002',
    })
    if (!begun.leaseToken) throw new Error('Expected active lease')
    const leaseArgs = { tokenIdentifier: userId, jobId: begun.jobId, leaseToken: begun.leaseToken, expectedRevision: begun.revision }
    const staged = await t.mutation(commands.generateFamilyCandidates, leaseArgs)
    expect(staged).toMatchObject({ status: 'quarantined', revision: 2 })
    if (!('revision' in staged)) throw new Error('Expected revision on staged')
    const validated = await t.mutation(commands.validateFamily, { ...leaseArgs, expectedRevision: staged.revision })
    expect(validated).toMatchObject({ status: 'validated', evidenceStatus: 'validated_inventory' })
    if (!('revision' in validated)) throw new Error('Expected revision on validated')
    const published = await t.mutation(commands.publishFamily, { ...leaseArgs, expectedRevision: validated.revision })
    expect(published).toMatchObject({ status: 'published', familyId: begun.familyId, evidenceStatus: 'validated_inventory' })

    // 1b. P1 #1 & P1 #4 inspection across ALL 3 delivered forms (A, B, C) and EVERY option label:
    //     zero verification/correctness/contradiction cue words, neutral declarative symmetry,
    //     4 comparable options per form, and distinct underlying source excerpts per form!
    const familyItems = await t.run(async (ctx) => {
      const items = await ctx.db.query('learnMeasurementItems')
        .withIndex('by_userId_and_familyId_and_familyRevision_and_formLabel', q =>
          q.eq('userId', userId).eq('familyId', begun.familyId))
        .take(7)
      return await Promise.all(items.map(async (item) => {
        const spec = (await ctx.db.get(item.scoringSpecId!))!
        const claims = await ctx.db.query('learnMeasurementClaims')
          .withIndex('by_userId_and_itemId_and_order', q => q.eq('userId', userId).eq('itemId', item._id))
          .take(8)
        const supports = await ctx.db.query('learnMeasurementSupports')
          .withIndex('by_userId_and_itemId', q => q.eq('userId', userId).eq('itemId', item._id))
          .take(16)
        return { item, spec, claims, supports }
      }))
    })
    expect(familyItems).toHaveLength(3)
    const bannedGiveawayWordRe = /\b(?:verified|consistent\s+with|supported\s+by|revers(?:e|es|ing)|contradict(?:s|ing)?|negat(?:e|es|ing)|discard(?:s|ing)?|correct|incorrect|distractor|study\s+notes|documented\s+in)\b/iu
    const seenCitedExcerpts = new Set<string>()
    const seenAcceptedTexts = new Set<string>()
    for (const { item, spec, claims, supports } of familyItems) {
      expect(item.prompt).toContain('Which observation do the assigned sources explicitly pair with')
      expect(item.declaredStimulus).toContain('Use each subject once')
      expect(item.deliveredOptions?.map(o => o.optionId)).toEqual(['srv_opt_1', 'srv_opt_2', 'srv_opt_3', 'srv_opt_4'])
      expect(detectKeyedOptionGiveawayCue(item.prompt!)).toBeNull()
      expect(bannedGiveawayWordRe.test(item.prompt!)).toBe(false)
      if (item.declaredStimulus) {
        expect(detectKeyedOptionGiveawayCue(item.declaredStimulus)).toBeNull()
        expect(bannedGiveawayWordRe.test(item.declaredStimulus)).toBe(false)
      }
      const optionTexts = item.deliveredOptions!.map(o => o.text)
      for (const text of optionTexts) {
        expect(detectKeyedOptionGiveawayCue(text)).toBeNull()
        expect(bannedGiveawayWordRe.test(text)).toBe(false)
        expect(text.endsWith('.')).toBe(true)
      }
      // Every option in a form shares the same neutral declarative subject prefix
      const firstTwoWords = optionTexts.map(text => text.split(/\s+/u).slice(0, 2).join(' '))
      expect(new Set(firstTwoWords).size).toBe(1)

      if (!spec.payload || spec.payload.kind !== 'keyed') throw new Error('Expected keyed spec')
      const acceptedId = spec.payload.acceptedSets[0]![0]!
      const acceptedOpt = item.deliveredOptions!.find(o => o.optionId === acceptedId)!
      expect(seenAcceptedTexts.has(acceptedOpt.text)).toBe(false)
      seenAcceptedTexts.add(acceptedOpt.text)

      // F3 support contract: key & solution claims pin strictly 1 unique target excerpt (distinct
      // across forms), while stimulus claim persists BOTH the target excerpt AND all 3 distinct
      // sibling distractor excerpts (4 unique excerpts total per form).
      const claimPartById = new Map(claims.map(claim => [String(claim._id), claim.part]))
      const keyExcerptIds = new Set(
        supports.filter(s => claimPartById.get(String(s.claimId)) === 'key').map(s => String(s.sourceExcerptId)),
      )
      const solutionExcerptIds = new Set(
        supports.filter(s => claimPartById.get(String(s.claimId)) === 'solution').map(s => String(s.sourceExcerptId)),
      )
      const stimulusSupports = supports.filter(s => claimPartById.get(String(s.claimId)) === 'stimulus')
      const stimulusExcerptIds = new Set(stimulusSupports.map(s => String(s.sourceExcerptId)))

      expect(keyExcerptIds.size).toBe(1)
      const citedExcerptId = [...keyExcerptIds][0]!
      expect(solutionExcerptIds).toEqual(keyExcerptIds)
      expect(stimulusSupports).toHaveLength(4)
      expect(stimulusExcerptIds.size).toBe(4)
      expect(stimulusExcerptIds.has(citedExcerptId)).toBe(true)
      expect(seenCitedExcerpts.has(citedExcerptId)).toBe(false)
      seenCitedExcerpts.add(citedExcerptId)
    }

    // 2. Enroll -> Grant -> Fetch via getAssessment -> Score via scoreMasterySubmission (100% end-to-end!)
    const enrolled = await owner.mutation(measurement.enrollProspect, {
      studySessionId: graph.studySessionId, familyId: begun.familyId, entryPoint: 'today',
    })
    expect(enrolled).toMatchObject({ status: 'admitted' })
    if (!enrolled.assignmentId) throw new Error('Expected admitted assignmentId')

    const opportunity = await t.run(ctx =>
      ctx.db.query('learnAssessmentOpportunities')
        .withIndex('by_userId_and_assignmentId_and_horizonDays', q =>
          q.eq('userId', userId).eq('assignmentId', enrolled.assignmentId!).eq('horizonDays', undefined))
        .unique(),
    )
    if (!opportunity || opportunity.assessmentPins.kind !== 'measurement') throw new Error('Expected cold opportunity')
    const reference = { version: LEARN_V2_PUBLIC_API_VERSION, assessmentOpportunityId: opportunity._id }
    const granted = await owner.mutation(api.learnV2Assessments.grantAssessmentDelivery, {
      ...reference, expectedRevision: opportunity.revision, idempotencyKey: 'm4-prod-grant-001',
    })
    expect(granted).toMatchObject({ status: 'granted', phase: 'test_open' })

    // 3. Seed published session content & verify P1 #3:
    //    KEEP LEARN_MEASUREMENT_CAPABILITIES.responses === true (real production default!).
    //    - When HAS_M4_PHASE_F_CAPABILITIES is false: getToday MUST omit learningVoidId on BOTH ready branches!
    //    - When HAS_M4_PHASE_F_CAPABILITIES is true: getToday projects learningVoidId!
    await t.run(async (ctx) => {
      const contentId = await ctx.db.insert('sessionContent', {
        userId, studySessionId: graph.studySessionId, studyPlanRevisionId: graph.studyPlanRevisionId,
        blueprintRevisionId: graph.blueprintRevisionId, objectiveId: graph.objectiveId,
        revision: 1, status: 'published', createdAt: now,
      })
      const claimId = await ctx.db.insert('sessionContentClaims', {
        userId, sessionContentId: contentId, order: 0, claim: 'Thermal activity depends on non-covalent structure.',
      })
      await ctx.db.insert('learnClaimSupports', {
        userId, sessionContentClaimId: claimId, sourceExcerptId: graph.sourceExcerptId, sourceSnapshotId: graph.sourceSnapshotId,
        entailment: 'entailed', conflictStatus: 'clear', evidenceStatus: 'evidence_available', verifierVersion: 'v1', confidence: 0.95,
      })
      await ctx.db.patch(graph.studySessionId, { status: 'ready' })
    })

    // Default off-mode with LEARN_MEASUREMENT_CAPABILITIES.responses === true (production default!):
    expect(policy.responses).toBe(true)
    phaseFFlags.enabled = false
    const todayPhaseFOffWithMeasurement = await owner.query(api.learnV2Today.getToday, {})
    expect(todayPhaseFOffWithMeasurement).toMatchObject({
      status: 'ready',
      sessionId: graph.studySessionId,
      plan: { blueprintRevisionId: graph.blueprintRevisionId },
      objective: { id: graph.objectiveId },
    })
    expect('learningVoidId' in (todayPhaseFOffWithMeasurement as Record<string, unknown>)).toBe(false)

    // Phase F enabled: getToday projects learningVoidId!
    phaseFFlags.enabled = true
    const todayPhaseFOn = await owner.query(api.learnV2Today.getToday, {})
    expect(todayPhaseFOn).toMatchObject({
      status: 'ready',
      learningVoidId: graph.learningVoidId,
      sessionId: graph.studySessionId,
      plan: { blueprintRevisionId: graph.blueprintRevisionId },
      objective: { id: graph.objectiveId },
    })
    phaseFFlags.enabled = false

    // Ordinary non-enrolled session with LEARN_MEASUREMENT_CAPABILITIES.responses === true AND Phase F === false:
    // getToday returns ready and MUST omit learningVoidId!
    const tOff = convexTest(schema, modules)
    const ownerOff = tOff.withIdentity(OWNER)
    await ownerOff.mutation(api.users.upsertUser, {})
    await tOff.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: userId, enabled: true })
    const offSessionId = await tOff.run(async (ctx) => {
      const folderId = await ctx.db.insert('folders', { userId, name: 'Off Parity Notes', documentCount: 0 })
      const voidId = await ctx.db.insert('learningVoids', {
        userId, folderId, title: 'Off Parity Void', status: 'scheduled', revision: 2, createdAt: now, updatedAt: now,
      })
      const bpId = await ctx.db.insert('learnBlueprints', { userId, learningVoidId: voidId, revision: 1, createdAt: now })
      const bpRevId = await ctx.db.insert('learnBlueprintRevisions', {
        userId, learningVoidId: voidId, blueprintId: bpId, revision: 1, recordRevision: 1, status: 'accepted', acceptedAt: now, createdAt: now, updatedAt: now,
      })
      await ctx.db.patch(voidId, { activeBlueprintRevisionId: bpRevId })
      const objId = await ctx.db.insert('learnObjectives', {
        userId, blueprintRevisionId: bpRevId, order: 0, title: 'Off parity objective', depth: 'working', assessmentContract: RUBRIC,
      })
      const planId = await ctx.db.insert('studyPlans', { userId, learningVoidId: voidId, revision: 1, createdAt: now })
      const planRevId = await ctx.db.insert('studyPlanRevisions', {
        userId, learningVoidId: voidId, studyPlanId: planId, revision: 1, recordRevision: 1, blueprintRevisionId: bpRevId, blueprintRecordRevision: 1,
        status: 'accepted', acceptedAt: now, timezone: 'UTC', createdAt: now, updatedAt: now,
      })
      await ctx.db.patch(planId, { activeRevisionId: planRevId })
      const sessId = await ctx.db.insert('studySessions', {
        userId, studyPlanRevisionId: planRevId, primaryObjectiveId: objId, status: 'ready', revision: 1, scheduledStartAt: now,
      })
      const docHash = await measurementDigest(richSources[0].excerpt)
      const docId = await ctx.db.insert('documents', {
        userId, folderId, filename: 'off-parity-notes.md', fileSize: richSources[0].excerpt.length, status: 'success',
        contentHash: docHash, sourceRevision: 'source.v1',
      })
      const srcId = await ctx.db.insert('learnSourceIdentities', {
        userId, learningVoidId: voidId, origin: 'folder_document', externalKey: 'off-src-v1', folderDocumentId: docId,
      })
      const snapId = await ctx.db.insert('learnSourceSnapshots', {
        userId, learningVoidId: voidId, blueprintRevisionId: bpRevId, sourceIdentityId: srcId, revision: 1, recordRevision: 1,
        status: 'user_accepted', effectiveStatus: 'user_accepted', rightsStatus: 'permitted', conflictStatus: 'clear',
        folderId, contentHash: docHash, sourceRevision: 'source.v1', createdAt: now,
      })
      const exId = await ctx.db.insert('learnSourceExcerpts', {
        userId, sourceSnapshotId: snapId, locator: 'bio:sec-4.1', excerpt: richSources[0].excerpt, rightsStatus: 'permitted',
      })
      await ctx.db.insert('learnObjectiveSources', { userId, objectiveId: objId, sourceSnapshotId: snapId, coverage: 'strong' })
      const contentId = await ctx.db.insert('sessionContent', {
        userId, studySessionId: sessId, studyPlanRevisionId: planRevId, blueprintRevisionId: bpRevId, objectiveId: objId,
        revision: 1, status: 'published', publicSourceAuditStatus: 'folder_only', createdAt: now,
      })
      const claimId = await ctx.db.insert('sessionContentClaims', {
        userId, sessionContentId: contentId, order: 0, claim: 'Thermal activity depends on non-covalent structure.',
      })
      await ctx.db.insert('learnClaimSupports', {
        userId, sessionContentClaimId: claimId, sourceExcerptId: exId, sourceSnapshotId: snapId,
        entailment: 'entailed', conflictStatus: 'clear', evidenceStatus: 'evidence_available', verifierVersion: 'v1', confidence: 0.95,
      })
      return sessId
    })
    expect(policy.responses).toBe(true)
    const todayOff = await ownerOff.query(api.learnV2Today.getToday, {})
    if (todayOff.status !== 'ready') throw new Error(`Expected todayOff ready, got: ${JSON.stringify(todayOff)}`)
    expect(todayOff).toMatchObject({ status: 'ready', sessionId: offSessionId })
    expect('learningVoidId' in (todayOff as Record<string, unknown>)).toBe(false)

    // And when Phase F flips ON, the ordinary ready branch projects learningVoidId!
    phaseFFlags.enabled = true
    const todayOrdinaryOn = await ownerOff.query(api.learnV2Today.getToday, {})
    expect(todayOrdinaryOn).toMatchObject({ status: 'ready', sessionId: offSessionId })
    expect(typeof (todayOrdinaryOn as Record<string, unknown>).learningVoidId).toBe('string')
    phaseFFlags.enabled = false

    // 4. Read server-issued srv_opt_* options from getAssessment, verify zero giveaway cues, submit accepted key, score 100%!
    const delivered = await owner.query(api.learnV2Assessments.getAssessment, reference)
    expect(delivered).toMatchObject({ status: 'delivered', phase: 'test_open' })
    if (delivered.status !== 'delivered') throw new Error('Expected delivered assessment')
    expect(delivered.prompt).toContain('Which observation do the assigned sources explicitly pair with')
    expect(delivered.declaredStimulus).toContain('Use each subject once')
    expect(JSON.stringify(delivered)).not.toMatch(/acceptedSets|Source matching exercise sha256|PRIVATE-ORDINARY-RUBRIC|propositionDigest|supportDigest/u)
    expect(delivered.deliveredOptions?.map(o => o.optionId)).toEqual(['srv_opt_1', 'srv_opt_2', 'srv_opt_3', 'srv_opt_4'])
    for (const opt of delivered.deliveredOptions ?? []) {
      expect(detectKeyedOptionGiveawayCue(opt.text)).toBeNull()
      expect(bannedGiveawayWordRe.test(opt.text)).toBe(false)
    }
    const spec = (await t.run(ctx => ctx.db.get(opportunity.assessmentPins.kind === 'measurement'
      ? opportunity.assessmentPins.itemPins.scoringSpecId
      : ('' as Id<'learnMeasurementScoringSpecs'>))))!
    if (!spec.payload || spec.payload.kind !== 'keyed') throw new Error('Expected keyed scoring spec')
    const correctKey = spec.payload.acceptedSets[0]![0]!
    const accepted = await owner.mutation(api.learnV2Mastery.acceptMasterySubmission, {
      submission: {
        version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
        idempotencyKey: 'm4-prod-submit-001',
        response: {
          target: { assessmentOpportunityId: opportunity._id },
          expectedRevision: 2,
          payload: { kind: 'keyed', keys: [correctKey] },
        },
      },
    })
    expect(accepted).toMatchObject({ kind: 'accepted', phase: 'submitted_sealed' })
    if (accepted.kind !== 'accepted') throw new Error('Expected accepted submission')
    const scored = await owner.action(api.learnV2Mastery.scoreMasterySubmission, {
      version: LEARN_V2_PUBLIC_API_VERSION, submissionId: accepted.submissionId, idempotencyKey: 'm4-prod-score-001',
    })
    expect(scored).toMatchObject({ status: 'scored', result: { scorePercent: 100, feedbackCodes: ['pass'] } })

    // 5. Fail-closed test A: thin/single-clause T0 source MUST stay quarantined with zero admitted items (NO modulo reuse!).
    const tThin = convexTest(schema, modules)
    const ownerThin = tThin.withIdentity(OWNER)
    await ownerThin.mutation(api.users.upsertUser, {})
    await tThin.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: userId, enabled: true })
    const thinSessionId = await tThin.run(async (ctx) => {
      const folderId = await ctx.db.insert('folders', { userId, name: 'Thin Source Notes', documentCount: 0 })
      const voidId = await ctx.db.insert('learningVoids', {
        userId, folderId, title: 'Thin Enzyme Void', status: 'scheduled', revision: 2, createdAt: now, updatedAt: now,
      })
      const bpId = await ctx.db.insert('learnBlueprints', { userId, learningVoidId: voidId, revision: 1, createdAt: now })
      const bpRevId = await ctx.db.insert('learnBlueprintRevisions', {
        userId, learningVoidId: voidId, blueprintId: bpId, revision: 1, recordRevision: 1, status: 'accepted', acceptedAt: now, createdAt: now, updatedAt: now,
      })
      await ctx.db.patch(voidId, { activeBlueprintRevisionId: bpRevId })
      const objId = await ctx.db.insert('learnObjectives', {
        userId, blueprintRevisionId: bpRevId, order: 0, title: 'Single clause topic', depth: 'working', assessmentContract: RUBRIC,
      })
      const planId = await ctx.db.insert('studyPlans', { userId, learningVoidId: voidId, revision: 1, createdAt: now })
      const planRevId = await ctx.db.insert('studyPlanRevisions', {
        userId, learningVoidId: voidId, studyPlanId: planId, revision: 1, recordRevision: 1, blueprintRevisionId: bpRevId, blueprintRecordRevision: 1,
        status: 'accepted', acceptedAt: now, timezone: 'UTC', createdAt: now, updatedAt: now,
      })
      await ctx.db.patch(planId, { activeRevisionId: planRevId })
      const sessId = await ctx.db.insert('studySessions', {
        userId, studyPlanRevisionId: planRevId, primaryObjectiveId: objId, status: 'planned', revision: 1, scheduledStartAt: now,
      })
      const singleClause = richSources[0].excerpt
      const singleUrl = 'https://enzyme-notes.example.invalid/thin-single-clause'
      const srcId = await ctx.db.insert('learnSourceIdentities', {
        userId, learningVoidId: voidId, origin: 'user_url', externalKey: 'thin-src-v1', canonicalUrl: singleUrl,
      })
      const snapId = await ctx.db.insert('learnSourceSnapshots', {
        userId, learningVoidId: voidId, blueprintRevisionId: bpRevId, sourceIdentityId: srcId, revision: 1, recordRevision: 1,
        status: 'user_accepted', effectiveStatus: 'user_accepted', rightsStatus: 'permitted', conflictStatus: 'clear',
        privateLocator: singleUrl, contentHash: await measurementDigest(singleClause), sourceRevision: 'source.v1', createdAt: now,
      })
      await ctx.db.insert('learnSourceExcerpts', {
        userId, sourceSnapshotId: snapId, locator: 'bio:sec-1.1', excerpt: singleClause, rightsStatus: 'permitted',
      })
      await ctx.db.insert('learnObjectiveSources', { userId, objectiveId: objId, sourceSnapshotId: snapId, coverage: 'strong' })
      await ctx.db.insert('learnAssessmentCatalogs', {
        userId, storageVersion: 'learn-v2.measurement-storage.v1', createdAt: now, catalogRevision: 1,
        instrumentationEpoch: 'synthetic.m4-06b-epoch.v1', historyCompleteness: 'prospective_complete',
        historyBasisVersion: 'synthetic.history.v1', historyCoverageWatermark: 'synthetic.coverage.v1',
        measurementCapability: { enabled: true },
      })
      return sessId
    })
    const begunThin = await tThin.mutation(commands.beginFamilyGeneration, {
      tokenIdentifier: userId, studySessionId: thinSessionId, expectedSessionRevision: 1,
      familyKey: 'm4-prod.keyed-thin.v1', revision: 1, coreFormCount: 3, equivalenceVersion: 'equivalence.v1',
      equivalenceDescriptorJson: JSON.stringify(descriptor), idempotencyKey: 'm4-prod-keyed-thin-001',
    })
    if (!begunThin.leaseToken) throw new Error('Expected lease for thin source test')
    const thinStage = await tThin.mutation(commands.generateFamilyCandidates, {
      tokenIdentifier: userId, jobId: begunThin.jobId, leaseToken: begunThin.leaseToken, expectedRevision: begunThin.revision,
    })
    expect(thinStage).toMatchObject({ status: 'quarantined', reasonCode: 'validation_unavailable' })
    const thinItems = await tThin.run(ctx => ctx.db.query('learnMeasurementItems').collect())
    expect(thinItems).toHaveLength(0)

    // 6. Fail-closed test B: withdrawing the T0 source blocks production generation (quarantined, never published!)
    await t.run(async (ctx) => {
      await withdrawObservedPublicAccess(ctx, { urls: [sourceUrl], reason: 'noarchive', now: now + 10_000 })
      await ctx.db.patch(graph.studySessionId, { status: 'planned' })
    })
    const begunWithdrawn = await t.mutation(commands.beginFamilyGeneration, {
      tokenIdentifier: userId, studySessionId: graph.studySessionId, expectedSessionRevision: 1,
      familyKey: 'm4-prod.keyed-withdrawn.v1', revision: 1, coreFormCount: 3, equivalenceVersion: 'equivalence.v1',
      equivalenceDescriptorJson: JSON.stringify(descriptor), idempotencyKey: 'm4-prod-keyed-withdrawn-001',
    })
    if (!begunWithdrawn.leaseToken) throw new Error('Expected lease')
    const rejectedStage = await t.mutation(commands.generateFamilyCandidates, {
      tokenIdentifier: userId, jobId: begunWithdrawn.jobId, leaseToken: begunWithdrawn.leaseToken, expectedRevision: begunWithdrawn.revision,
    })
    expect(rejectedStage).toMatchObject({ status: 'quarantined', reasonCode: 'validation_unavailable' })
  })

  test('Astra P1 #1 & P1 #4 regression: independent sourceKey/harness/equivalence verifier binds live excerpts, verifies sourceKeyDigest, and rejects synthetic digests, unsupported claims, giveaway wording, and duplicate-clause forms', async () => {
    const now = Date.now()
    const excerpt1Text = 'Within the active thermal range, warming raises collision frequency; above the upper thermal limit, non-covalent active-site bonds unfold.'
    const excerpt2Text = 'Competitive inhibitors bind directly to the active site and raise apparent Km without changing Vmax.'
    const locator1 = 'bio:sec-4.2'
    const locator2 = 'bio:sec-4.3'
    const contentHash1 = await measurementDigest(excerpt1Text)
    const contentHash2 = await measurementDigest(excerpt2Text)
    const excerptDigest1 = await measurementDigest(excerpt1Text)
    const locatorDigest1 = await measurementDigest(locator1)

    const liveSource1 = {
      _id: 'snap_live_1' as Id<'learnSourceSnapshots'>,
      _creationTime: now,
      userId: OWNER.tokenIdentifier,
      learningVoidId: 'void_1' as Id<'learningVoids'>,
      sourceIdentityId: 'ident_1' as Id<'learnSourceIdentities'>,
      revision: 1,
      recordRevision: 1,
      status: 'user_accepted' as const,
      effectiveStatus: 'user_accepted' as const,
      rightsStatus: 'permitted' as const,
      conflictStatus: 'clear' as const,
      contentHash: contentHash1,
      sourceRevision: 'source.v1',
      createdAt: now,
    } as Doc<'learnSourceSnapshots'>
    const liveExcerpt1 = {
      _id: 'ex_live_1' as Id<'learnSourceExcerpts'>,
      _creationTime: now,
      userId: OWNER.tokenIdentifier,
      sourceSnapshotId: liveSource1._id,
      locator: locator1,
      excerpt: excerpt1Text,
      rightsStatus: 'permitted' as const,
    } as Doc<'learnSourceExcerpts'>
    const liveSource2 = {
      ...liveSource1,
      _id: 'snap_live_2' as Id<'learnSourceSnapshots'>,
      contentHash: contentHash2,
    } as Doc<'learnSourceSnapshots'>
    const liveExcerpt2 = {
      ...liveExcerpt1,
      _id: 'ex_live_2' as Id<'learnSourceExcerpts'>,
      sourceSnapshotId: liveSource2._id,
      locator: locator2,
      excerpt: excerpt2Text,
    } as Doc<'learnSourceExcerpts'>

    const pinBase1 = {
      sourceSnapshotId: liveSource1._id,
      sourceSnapshotRevision: 1,
      sourceRecordRevision: 1,
      sourceContentHash: contentHash1,
      sourceRevision: 'source.v1',
      sourceExcerptId: liveExcerpt1._id,
      excerptDigest: excerptDigest1,
      locatorDigest: locatorDigest1,
      supportRevision: 1,
      rightsStatus: 'permitted' as const,
      accessStatus: 'available' as const,
      conflictStatus: 'none' as const,
      entailment: 'entailed' as const,
      verifierVersion: 'verifier.v1',
      verifierModel: 'deterministic',
    }
    const support1 = { ...pinBase1, supportDigest: await measurementDigest(pinBase1) }

    const buildClaims = (sup: typeof support1) => (['stimulus', 'key', 'solution'] as const).map((part, order) => ({
      order,
      part,
      claim: `${part} bound to thermal enzyme assay.`,
      revision: 1,
      supports: [sup],
    }))

    const buildDigests = async (member: {
      prompt: string
      declaredStimulus: string | null
      responseSpec: { kind: 'keyed', version: string, maxSelections: number }
      deliveredOptions: LearnDeliveredOption[]
      privateScoring: { kind: 'keyed', acceptedSets: string[][], normalizationVersion: string }
      referenceSolution: string
      derivation: string
      scoringBinding: typeof DETERMINISTIC_BINDING
      claims: ReturnType<typeof buildClaims>
    }) => {
      const itemDigest = await measurementDigest(measurementPromptDigestPayload({
        prompt: member.prompt,
        declaredStimulus: member.declaredStimulus,
        responseSpec: member.responseSpec,
        deliveredOptions: member.deliveredOptions,
      }))
      const scoringDigest = await measurementDigest({
        payload: member.privateScoring,
        referenceSolution: member.referenceSolution,
        derivation: member.derivation,
        scoringBinding: member.scoringBinding,
      })
      const claimManifest = await Promise.all(member.claims.map(async claim => ({
        ...claim,
        claimDigest: await measurementDigest(claim.claim),
      })))
      const sourceKeyDigest = await measurementDigest(claimManifest)
      return { itemDigest, scoringDigest, sourceKeyDigest }
    }

    // 1. Valid multi-select keyed item backed by REAL canonical liveSource1 + liveExcerpt1 + real sourceKeyDigest passes!
    const multiSelectMember = {
      formLabel: 'A' as const,
      reserve: false,
      prompt: 'Select BOTH thermal regimes observed in the enzyme stability assay.',
      declaredStimulus: 'Evaluate two thermal regimes for enzyme stability.',
      responseSpec: { kind: 'keyed' as const, version: 'response.v1', maxSelections: 2 },
      deliveredOptions: [
        { optionId: 'srv_opt_1', text: 'Collision frequency increases with warming inside the active thermal range.' },
        { optionId: 'srv_opt_2', text: 'Non-covalent active-site bonds unfold above the upper thermal threshold.' },
        { optionId: 'srv_opt_3', text: 'Within the active thermal range, warming lowers collision frequency.' },
      ],
      privateScoring: {
        kind: 'keyed' as const,
        acceptedSets: [['srv_opt_1', 'srv_opt_2']],
        normalizationVersion: 'normalize.v1',
      },
      referenceSolution: 'Select both thermal outcomes (slot 1 and slot 2).',
      derivation: 'Mapped to the thermal enzyme assay clauses.',
      scoringBinding: DETERMINISTIC_BINDING,
      claims: buildClaims(support1),
    }
    const validDigests = await buildDigests(multiSelectMember)
    const validSourceKey = await verifyKeyedSourceKey({
      member: multiSelectMember,
      ...validDigests,
      excerpts: [liveExcerpt1],
      sources: [liveSource1],
    })
    expect(validSourceKey).toMatchObject({ decision: 'pass', coverage: 'complete' })
    const validHarness = await runKeyedMeasurementHarness({
      member: multiSelectMember,
      ...validDigests,
      excerpts: [liveExcerpt1],
      sources: [liveSource1],
    })
    expect(validHarness).not.toBeNull()
    expect(validHarness?.checks).toEqual({
      sourceKeyProof: true,
      wrong: true,
      partial: true,
      injection: true,
      scorer: true,
    })

    // 2. Synthetic / tampered sourceKeyDigest MUST reject fail-closed!
    const syntheticDigest = await measurementDigest({
      itemDigest: validDigests.itemDigest,
      scoringDigest: validDigests.scoringDigest,
      coveredParts: ['stimulus', 'key', 'solution'],
    })
    expect(await verifyKeyedSourceKey({
      member: multiSelectMember,
      itemDigest: validDigests.itemDigest,
      scoringDigest: validDigests.scoringDigest,
      sourceKeyDigest: syntheticDigest,
      excerpts: [liveExcerpt1],
      sources: [liveSource1],
    })).toMatchObject({ decision: 'reject', coverage: 'complete' })
    expect(await runKeyedMeasurementHarness({
      member: multiSelectMember,
      itemDigest: validDigests.itemDigest,
      scoringDigest: validDigests.scoringDigest,
      sourceKeyDigest: syntheticDigest,
      excerpts: [liveExcerpt1],
      sources: [liveSource1],
    })).toBeNull()

    // 3. Missing live excerpts or sources MUST reject fail-closed (never self-certify)!
    expect(await verifyKeyedSourceKey({
      member: multiSelectMember,
      ...validDigests,
    })).toMatchObject({ decision: 'reject', coverage: 'complete' })
    expect(await runKeyedMeasurementHarness({
      member: multiSelectMember,
      ...validDigests,
      excerpts: [liveExcerpt1],
    })).toBeNull()

    // 4. Unsupported accepted option claiming entailment: 'entailed' MUST reject fail-closed!
    const unsupportedAcceptedMember = {
      ...multiSelectMember,
      responseSpec: { kind: 'keyed' as const, version: 'response.v1', maxSelections: 1 },
      deliveredOptions: [
        { optionId: 'srv_opt_1', text: 'Covalent peptide backbones instantly crystallize at room temperature.' },
        { optionId: 'srv_opt_2', text: 'Magnetic fields convert soluble enzymes into crystalline quartz lattices.' },
        { optionId: 'srv_opt_3', text: 'Atmospheric nitrogen permanently cross-links ribosomal RNA strands.' },
      ],
      privateScoring: {
        kind: 'keyed' as const,
        acceptedSets: [['srv_opt_1']],
        normalizationVersion: 'normalize.v1',
      },
    }
    const unsupportedDigests = await buildDigests(unsupportedAcceptedMember)
    expect(await verifyKeyedSourceKey({
      member: unsupportedAcceptedMember,
      ...unsupportedDigests,
      excerpts: [liveExcerpt1],
      sources: [liveSource1],
    })).toMatchObject({ decision: 'reject', coverage: 'complete' })

    // 4b. Entailed distractor (a distractor option that IS factually entailed by the live excerpt!) MUST reject fail-closed!
    const entailedDistractorMember = {
      ...multiSelectMember,
      responseSpec: { kind: 'keyed' as const, version: 'response.v1', maxSelections: 1 },
      deliveredOptions: [
        { optionId: 'srv_opt_1', text: 'Collision frequency increases with warming inside the active thermal range.' },
        { optionId: 'srv_opt_2', text: 'Non-covalent active-site bonds unfold above the upper thermal threshold.' },
        { optionId: 'srv_opt_3', text: 'Within the active thermal range, warming lowers collision frequency.' },
      ],
      privateScoring: {
        kind: 'keyed' as const,
        acceptedSets: [['srv_opt_1']],
        normalizationVersion: 'normalize.v1',
      },
    }
    const entailedDistractorDigests = await buildDigests(entailedDistractorMember)
    expect(await verifyKeyedSourceKey({
      member: entailedDistractorMember,
      ...entailedDistractorDigests,
      excerpts: [liveExcerpt1],
      sources: [liveSource1],
    })).toMatchObject({ decision: 'reject', coverage: 'complete' })

    // 5. Giveaway wording cue ("It follows the verified relationship" / "reverses the verified relationship") MUST reject fail-closed!
    const giveawayMember = {
      ...multiSelectMember,
      responseSpec: { kind: 'keyed' as const, version: 'response.v1', maxSelections: 1 },
      deliveredOptions: [
        { optionId: 'srv_opt_1', text: 'It follows the verified relationship: warming raises collision frequency within the active thermal range.' },
        { optionId: 'srv_opt_2', text: 'It reverses the verified relationship, claiming the opposite outcome occurs whenever warming happens.' },
        { optionId: 'srv_opt_3', text: 'Within the active thermal range, warming lowers collision frequency.' },
      ],
      privateScoring: {
        kind: 'keyed' as const,
        acceptedSets: [['srv_opt_1']],
        normalizationVersion: 'normalize.v1',
      },
    }
    const giveawayDigests = await buildDigests(giveawayMember)
    expect(await verifyKeyedSourceKey({
      member: giveawayMember,
      ...giveawayDigests,
      excerpts: [liveExcerpt1],
      sources: [liveSource1],
    })).toMatchObject({ decision: 'reject', coverage: 'complete' })
    expect(await runKeyedMeasurementHarness({
      member: giveawayMember,
      ...giveawayDigests,
      excerpts: [liveExcerpt1],
      sources: [liveSource1],
    })).toBeNull()

    // 6. Duplicate-clause forms (two forms repeating the SAME underlying source clause) MUST fail closed in BOTH
    //    verifyKeyedFamilyEquivalence AND compareKeyedMeasurementFamily!
    const duplicateFormA = {
      ...multiSelectMember,
      formLabel: 'A' as const,
      prompt: 'In enzyme kinetics, which statement describes warming within the active thermal range?',
      responseSpec: { kind: 'keyed' as const, version: 'response.v1', maxSelections: 1 },
      deliveredOptions: [
        { optionId: 'srv_opt_1', text: 'Within the active thermal range, warming raises collision frequency.' },
        { optionId: 'srv_opt_2', text: 'Within the active thermal range, warming crystallizes covalent peptide bonds.' },
        { optionId: 'srv_opt_3', text: 'Within the active thermal range, warming neutralizes strong mineral acids.' },
      ],
      privateScoring: { kind: 'keyed' as const, acceptedSets: [['srv_opt_1']], normalizationVersion: 'normalize.v1' },
    }
    const duplicateFormB = {
      ...duplicateFormA,
      formLabel: 'B' as const,
      prompt: 'In thermal kinetics, which outcome characterizes warming within the active thermal range?',
      deliveredOptions: [
        { optionId: 'srv_opt_1', text: 'Collision frequency increases with warming inside the active thermal range.' },
        { optionId: 'srv_opt_2', text: 'Covalent peptide backbones instantly crystallize at room temperature.' },
        { optionId: 'srv_opt_3', text: 'Magnetic fields convert soluble enzymes into crystalline quartz lattices.' },
      ],
    }
    const fakeFamily = {
      _id: 'fam_dup' as Id<'learnMeasurementFamilies'>,
      coreFormCount: 2,
      equivalenceDescriptor: { responseModality: 'keyed' },
    } as Doc<'learnMeasurementFamilies'>
    expect(await verifyKeyedFamilyEquivalence({
      family: fakeFamily,
      members: [duplicateFormA, duplicateFormB],
      excerpts: [liveExcerpt1, liveExcerpt2],
      sources: [liveSource1, liveSource2],
    })).toMatchObject({ decision: 'reject', coverage: 'complete' })
    expect(await compareKeyedMeasurementFamily({
      purpose: 'measurement',
      content: [duplicateFormA, duplicateFormB],
      sources: [liveExcerpt1, liveExcerpt2],
    })).toMatchObject({ decision: 'reject', coverage: 'complete' })

    // 7. F4 P1 regression: opposite-direction verb reversal ("decreases" vs source "raises"),
    //    unverified verb swaps ("reverses", "halves", "eliminates", "fluctuates"), and boundary
    //    reversal ("below" vs source "above") MUST reject even with authentic recomputed digests!
    const reversedVerbMember = {
      ...multiSelectMember,
      deliveredOptions: [
        { optionId: 'srv_opt_1', text: 'Collision frequency decreases with warming inside the active thermal range.' },
        { optionId: 'srv_opt_2', text: 'Non-covalent active-site bonds unfold above the upper thermal threshold.' },
        { optionId: 'srv_opt_3', text: 'Within the active thermal range, warming lowers collision frequency.' },
      ],
    }
    const reversedVerbDigests = await buildDigests(reversedVerbMember)
    expect(await verifyKeyedSourceKey({
      member: reversedVerbMember,
      ...reversedVerbDigests,
      excerpts: [liveExcerpt1],
      sources: [liveSource1],
    })).toMatchObject({ decision: 'reject', coverage: 'complete' })
    expect(await runKeyedMeasurementHarness({
      member: reversedVerbMember,
      ...reversedVerbDigests,
      excerpts: [liveExcerpt1],
      sources: [liveSource1],
    })).toBeNull()

    for (const swappedVerb of ['doubles', 'multiplies', 'maximizes', 'reverses', 'halves', 'eliminates', 'fluctuates']) {
      const swappedMember = {
        ...multiSelectMember,
        deliveredOptions: [
          { optionId: 'srv_opt_1', text: `Collision frequency ${swappedVerb} with warming inside the active thermal range.` },
          { optionId: 'srv_opt_2', text: 'Non-covalent active-site bonds unfold above the upper thermal threshold.' },
          { optionId: 'srv_opt_3', text: 'Within the active thermal range, warming lowers collision frequency.' },
        ],
      }
      const swappedDigests = await buildDigests(swappedMember)
      expect(await verifyKeyedSourceKey({
        member: swappedMember,
        ...swappedDigests,
        excerpts: [liveExcerpt1],
        sources: [liveSource1],
      })).toMatchObject({ decision: 'reject', coverage: 'complete' })
      expect(await runKeyedMeasurementHarness({
        member: swappedMember,
        ...swappedDigests,
        excerpts: [liveExcerpt1],
        sources: [liveSource1],
      })).toBeNull()
    }

    const reversedBoundMember = {
      ...multiSelectMember,
      deliveredOptions: [
        { optionId: 'srv_opt_1', text: 'Collision frequency increases with warming inside the active thermal range.' },
        { optionId: 'srv_opt_2', text: 'Non-covalent active-site bonds unfold below the upper thermal threshold.' },
        { optionId: 'srv_opt_3', text: 'Within the active thermal range, warming lowers collision frequency.' },
      ],
    }
    const reversedBoundDigests = await buildDigests(reversedBoundMember)
    expect(await verifyKeyedSourceKey({
      member: reversedBoundMember,
      ...reversedBoundDigests,
      excerpts: [liveExcerpt1],
      sources: [liveSource1],
    })).toMatchObject({ decision: 'reject', coverage: 'complete' })

    // Stage 0 D2 regression: contracted negation ("doesn't") MUST reject even with authentic recomputed digests!
    const contractedNegMember = {
      ...multiSelectMember,
      deliveredOptions: [
        { optionId: 'srv_opt_1', text: 'Warming doesn\'t raise collision frequency inside the active thermal range.' },
        { optionId: 'srv_opt_2', text: 'Non-covalent active-site bonds unfold above the upper thermal threshold.' },
        { optionId: 'srv_opt_3', text: 'Within the active thermal range, warming lowers collision frequency.' },
      ],
    }
    const contractedNegDigests = await buildDigests(contractedNegMember)
    expect(await verifyKeyedSourceKey({
      member: contractedNegMember,
      ...contractedNegDigests,
      excerpts: [liveExcerpt1],
      sources: [liveSource1],
    })).toMatchObject({ decision: 'reject', coverage: 'complete' })
    expect(await runKeyedMeasurementHarness({
      member: contractedNegMember,
      ...contractedNegDigests,
      excerpts: [liveExcerpt1],
      sources: [liveSource1],
    })).toBeNull()

    // Cycle 2 F4 symbolic relational operator regression: pH > 7 vs pH < 7 MUST reject even in exact-normalized fast path!
    const phExcerptText = 'The enzyme remains active at pH > 7 inside alkaline cytosolic buffers.'
    const phContentHash = await measurementDigest(phExcerptText)
    const phExcerptDigest = await measurementDigest(phExcerptText)
    const phSource = {
      ...liveSource1,
      _id: 'snap_live_ph' as Id<'learnSourceSnapshots'>,
      contentHash: phContentHash,
    } as Doc<'learnSourceSnapshots'>
    const phExcerpt = {
      ...liveExcerpt1,
      _id: 'ex_live_ph' as Id<'learnSourceExcerpts'>,
      sourceSnapshotId: phSource._id,
      excerpt: phExcerptText,
    } as Doc<'learnSourceExcerpts'>
    const phPinBase = {
      ...pinBase1,
      sourceSnapshotId: phSource._id,
      sourceContentHash: phContentHash,
      sourceExcerptId: phExcerpt._id,
      excerptDigest: phExcerptDigest,
    }
    const phSupport = { ...phPinBase, supportDigest: await measurementDigest(phPinBase) }
    const phFlippedMember = {
      ...multiSelectMember,
      responseSpec: { kind: 'keyed' as const, version: 'response.v1', maxSelections: 1 },
      deliveredOptions: [
        { optionId: 'srv_opt_1', text: 'The enzyme remains active at pH < 7 inside alkaline cytosolic buffers.' },
        { optionId: 'srv_opt_2', text: 'The enzyme remains inactive at pH > 7 inside alkaline cytosolic buffers.' },
      ],
      privateScoring: {
        kind: 'keyed' as const,
        acceptedSets: [['srv_opt_1']],
        normalizationVersion: 'normalize.v1',
      },
      claims: buildClaims(phSupport),
    }
    const phFlippedDigests = await buildDigests(phFlippedMember)
    expect(await verifyKeyedSourceKey({
      member: phFlippedMember,
      ...phFlippedDigests,
      excerpts: [phExcerpt],
      sources: [phSource],
    })).toMatchObject({ decision: 'reject', coverage: 'complete' })
    const phMatchingMember = {
      ...phFlippedMember,
      deliveredOptions: [
        { optionId: 'srv_opt_1', text: 'The enzyme remains active at pH > 7 inside alkaline cytosolic buffers.' },
        { optionId: 'srv_opt_2', text: 'The enzyme remains inactive at pH > 7 inside alkaline cytosolic buffers.' },
      ],
    }
    const phMatchingDigests = await buildDigests(phMatchingMember)
    expect(await verifyKeyedSourceKey({
      member: phMatchingMember,
      ...phMatchingDigests,
      excerpts: [phExcerpt],
      sources: [phSource],
    })).toMatchObject({ decision: 'pass', coverage: 'complete' })
    expect(await runKeyedMeasurementHarness({
      member: phMatchingMember,
      ...phMatchingDigests,
      excerpts: [phExcerpt],
      sources: [phSource],
    })).not.toBeNull()

    // P1-A quantitative operand regression: pH > 8 and pH > 70 (plus flipped pH < 7) MUST reject in BOTH
    // verifyKeyedSourceKey AND runKeyedMeasurementHarness even with authentic recomputed digests!
    for (const mismatchedPhOption of [
      'The enzyme remains active at pH < 7 inside alkaline cytosolic buffers.',
      'The enzyme remains active at pH > 8 inside alkaline cytosolic buffers.',
      'The enzyme remains active at pH > 70 inside alkaline cytosolic buffers.',
    ]) {
      const mismatchedMember = {
        ...phFlippedMember,
        deliveredOptions: [
          { optionId: 'srv_opt_1', text: mismatchedPhOption },
          { optionId: 'srv_opt_2', text: 'The enzyme remains inactive at pH > 7 inside alkaline cytosolic buffers.' },
        ],
      }
      const mismatchedDigests = await buildDigests(mismatchedMember)
      expect(await verifyKeyedSourceKey({
        member: mismatchedMember,
        ...mismatchedDigests,
        excerpts: [phExcerpt],
        sources: [phSource],
      })).toMatchObject({ decision: 'reject', coverage: 'complete' })
      expect(await runKeyedMeasurementHarness({
        member: mismatchedMember,
        ...mismatchedDigests,
        excerpts: [phExcerpt],
        sources: [phSource],
      })).toBeNull()
    }

    // P1-A single-word subject & magnitude-specific verb grounding regression:
    // Source: "Warming raises collision frequency inside the active thermal range."
    const singleWordExcerptText = 'Warming raises collision frequency inside the active thermal range.'
    const singleWordContentHash = await measurementDigest(singleWordExcerptText)
    const singleWordExcerptDigest = await measurementDigest(singleWordExcerptText)
    const singleWordSource = {
      ...liveSource1,
      _id: 'snap_live_single_word' as Id<'learnSourceSnapshots'>,
      contentHash: singleWordContentHash,
    } as Doc<'learnSourceSnapshots'>
    const singleWordExcerpt = {
      ...liveExcerpt1,
      _id: 'ex_live_single_word' as Id<'learnSourceExcerpts'>,
      sourceSnapshotId: singleWordSource._id,
      excerpt: singleWordExcerptText,
    } as Doc<'learnSourceExcerpts'>
    const singleWordPinBase = {
      ...pinBase1,
      sourceSnapshotId: singleWordSource._id,
      sourceContentHash: singleWordContentHash,
      sourceExcerptId: singleWordExcerpt._id,
      excerptDigest: singleWordExcerptDigest,
    }
    const singleWordSupport = { ...singleWordPinBase, supportDigest: await measurementDigest(singleWordPinBase) }
    const singleWordPassMember = {
      ...phFlippedMember,
      deliveredOptions: [
        { optionId: 'srv_opt_1', text: 'Warming increases collision frequency inside the active thermal range.' },
        { optionId: 'srv_opt_2', text: 'Warming lowers collision frequency inside the active thermal range.' },
      ],
      claims: buildClaims(singleWordSupport),
    }
    const singleWordPassDigests = await buildDigests(singleWordPassMember)
    expect(await verifyKeyedSourceKey({
      member: singleWordPassMember,
      ...singleWordPassDigests,
      excerpts: [singleWordExcerpt],
      sources: [singleWordSource],
    })).toMatchObject({ decision: 'pass', coverage: 'complete' })
    expect(await runKeyedMeasurementHarness({
      member: singleWordPassMember,
      ...singleWordPassDigests,
      excerpts: [singleWordExcerpt],
      sources: [singleWordSource],
    })).not.toBeNull()

    for (const badSingleWordOption of [
      'Warming doubles collision frequency inside the active thermal range.',
      'Warming multiplies collision frequency inside the active thermal range.',
      'Warming maximizes collision frequency inside the active thermal range.',
      'Warming minimizes collision frequency inside the active thermal range.',
      'Warming halves collision frequency inside the active thermal range.',
      'Warming increases collision frequency twofold inside the active thermal range.',
      'It doubles collision frequency inside the active thermal range.',
    ]) {
      const badSingleWordMember = {
        ...singleWordPassMember,
        deliveredOptions: [
          { optionId: 'srv_opt_1', text: badSingleWordOption },
          { optionId: 'srv_opt_2', text: 'Warming lowers collision frequency inside the active thermal range.' },
        ],
      }
      const badSingleWordDigests = await buildDigests(badSingleWordMember)
      expect(await verifyKeyedSourceKey({
        member: badSingleWordMember,
        ...badSingleWordDigests,
        excerpts: [singleWordExcerpt],
        sources: [singleWordSource],
      })).toMatchObject({ decision: 'reject', coverage: 'complete' })
      expect(await runKeyedMeasurementHarness({
        member: badSingleWordMember,
        ...badSingleWordDigests,
        excerpts: [singleWordExcerpt],
        sources: [singleWordSource],
      })).toBeNull()
    }

    // Positive control: original "increases" paraphrase still passes!
    expect(await verifyKeyedSourceKey({
      member: multiSelectMember,
      ...validDigests,
      excerpts: [liveExcerpt1],
      sources: [liveSource1],
    })).toMatchObject({ decision: 'pass', coverage: 'complete' })
  })

  test('Stage 0 Cycle 1 grammatical agreement regression: -zes/caches pluralization, singular does/has classification, and plural base verbs', async () => {
    const clauses = [
      'The folded enzyme does not unfold at moderate room temperature.',
      'The selective catalyst has tight binding affinity for phosphorylated intermediates.',
      'A phosphatase complex catalyzes rapid hydrolysis of terminal phosphate groups.',
      'The anchoring subunit attaches regulatory domains to intracellular membranes.',
      'An edge proxy caches immutable response headers across regional nodes.',
      'Membrane channels carry sodium ions across polarized axonal membranes.',
      'Allosteric effectors modify catalytic turnover without occupying active pockets.',
    ]
    const sources = clauses.map((text, idx) => ({
      _id: `snap_gram_${idx}` as Id<'learnSourceSnapshots'>,
      sourceKind: 'public_oer',
      canonicalUrl: `https://oer.example.org/bio/gram-${idx}`,
      status: 'user_accepted',
      effectiveStatus: 'user_accepted',
      rightsStatus: 'permitted',
      conflictStatus: 'clear',
      contentHash: `sha256:${`gram_s_${idx}_`.padEnd(64, 'a').slice(0, 64)}`,
      sourceRevision: 1,
      evidenceStatus: 'available',
    }) as unknown as Doc<'learnSourceSnapshots'>)
    const excerpts = clauses.map((text, idx) => ({
      _id: `exc_gram_${idx}` as Id<'learnSourceExcerpts'>,
      sourceSnapshotId: sources[idx]!._id,
      excerpt: text,
      locator: `Section ${idx + 1}`,
      rightsStatus: 'permitted',
      evidenceStatus: 'available',
    }) as unknown as Doc<'learnSourceExcerpts'>)

    const family = {
      _id: 'fam_gram' as Id<'learnMeasurementFamilies'>,
      coreFormCount: 3,
      blueprintRecordRevision: 1,
      assessmentContractVersion: 'contract.v1',
      depth: 'functional',
      equivalenceDescriptor: {
        operation: MATCHING_OPERATION,
        responseModality: 'keyed',
        criteriaDigest: await measurementDigest({ kind: 'keyed' }),
        thresholdVersion: 'threshold.v1',
      },
    } as unknown as Doc<'learnMeasurementFamilies'>

    const generated = await generateKeyedMeasurementFamily({
      family,
      sources,
      keyedContext: {
        sourceWithdrawn: false,
        excerptOverflow: false,
        protocolMismatch: false,
        scoringBinding: null,
        objective: {
          _id: 'obj_gram' as Id<'learnObjectives'>,
          title: 'Biochemical Catalysis',
          assessmentContract: MATCHING_RUBRIC,
        } as unknown as Doc<'learnObjectives'>,
        excerpts: sources.map((source, idx) => ({ source, excerpt: excerpts[idx]! })),
      },
    })

    expect(generated).not.toBeNull()
    expect(generated!.members.length).toBe(3)

    const allOptionTexts = generated!.members.flatMap(m => (m.deliveredOptions ?? []).map(o => o.text))
    for (const text of allOptionTexts) {
      expect(text).not.toMatch(/\b(?:catalyz|stabiliz|cach|attache|detache|neutraliz|oxidiz)\b/iu)
      expect(detectKeyedOptionGiveawayCue(text)).toBeNull()
    }

    // Singular "does" / "has" subjects must keep singular verb agreement on all cross-paired distractors.
    const singularMembers = generated!.members.filter(m =>
      (m.deliveredOptions ?? []).length > 0
      && (m.deliveredOptions ?? []).every(o =>
        o.text.startsWith('The folded enzyme ') || o.text.startsWith('The selective catalyst '),
      ),
    )
    expect(singularMembers.length).toBeGreaterThanOrEqual(1)
    for (const m of singularMembers) {
      for (const opt of m.deliveredOptions ?? []) {
        expect(opt.text).not.toMatch(/^(?:The folded enzyme|The selective catalyst) (?:carry|catalyze|attach|cache|modify)\b/u)
      }
    }

    // Plural-first ordering puts catalyzes/attaches/caches immediately after the two plural subjects so
    // form 0 pairs modify/catalyze/attach and form 1 pairs catalyze/attach/cache (all 3 exercised).
    const pluralOrderedSources = [sources[5]!, sources[6]!, sources[2]!, sources[3]!, sources[4]!, sources[0]!, sources[1]!]
    const pluralFirst = await generateKeyedMeasurementFamily({
      family,
      sources: pluralOrderedSources,
      keyedContext: {
        sourceWithdrawn: false,
        excerptOverflow: false,
        protocolMismatch: false,
        scoringBinding: null,
        objective: {
          _id: 'obj_gram' as Id<'learnObjectives'>,
          title: 'Biochemical Catalysis',
          assessmentContract: MATCHING_RUBRIC,
        } as unknown as Doc<'learnObjectives'>,
        excerpts: pluralOrderedSources.map(source => ({
          source,
          excerpt: excerpts.find(e => e.sourceSnapshotId === source._id)!,
        })),
      },
    })
    expect(pluralFirst).not.toBeNull()
    const pluralSubjects = ['Membrane channels ', 'Allosteric effectors ']
    const pluralMembers = pluralFirst!.members.filter(m =>
      (m.deliveredOptions ?? []).some(o => pluralSubjects.some(p => o.text.startsWith(p))),
    )
    expect(pluralMembers.length).toBe(2)
    const pluralOptionTexts = pluralMembers.flatMap(m => (m.deliveredOptions ?? []).map(o => o.text))
    expect(pluralOptionTexts.some(t => /\bcatalyze\b/u.test(t))).toBe(true)
    expect(pluralOptionTexts.some(t => /\battach\b/u.test(t))).toBe(true)
    expect(pluralOptionTexts.some(t => /\bcache\b/u.test(t))).toBe(true)
    for (const text of pluralOptionTexts) {
      expect(text).not.toMatch(/\b(?:catalyz|stabiliz|cach|attache|detache)\b/iu)
      expect(text).not.toMatch(/^(?:Membrane channels|Allosteric effectors) (?:does|has|caches|catalyzes|attaches)\b/u)
    }
  })

  test('F1 P1 regression: modal/invariant targets NEVER cross-pair with non-modal singular/plural predicates, skip cleanly when non-modal pool suffices, and cross-pair symmetrically when all propositions are modal', async () => {
    const buildFixtures = async (clauses: readonly string[], prefix: string, coreFormCount: 2 | 3) => {
      const sources = await Promise.all(clauses.map(async (text, idx) => ({
        _id: `snap_${prefix}_${idx}` as Id<'learnSourceSnapshots'>,
        sourceKind: 'public_oer',
        canonicalUrl: `https://oer.example.org/bio/${prefix}-${idx}`,
        revision: 1,
        recordRevision: 1,
        status: 'user_accepted',
        effectiveStatus: 'user_accepted',
        rightsStatus: 'permitted',
        conflictStatus: 'clear',
        contentHash: await measurementDigest(text),
        sourceRevision: 'source.v1',
        evidenceStatus: 'available',
      }) as unknown as Doc<'learnSourceSnapshots'>))
      const excerpts = clauses.map((text, idx) => ({
        _id: `exc_${prefix}_${idx}` as Id<'learnSourceExcerpts'>,
        sourceSnapshotId: sources[idx]!._id,
        excerpt: text,
        locator: `Section ${prefix}-${idx + 1}`,
        rightsStatus: 'permitted',
        evidenceStatus: 'available',
      }) as unknown as Doc<'learnSourceExcerpts'>)
      const family = {
        _id: `fam_${prefix}` as Id<'learnMeasurementFamilies'>,
        familyKey: `fam.${prefix}.v1`,
        revision: 1,
        coreFormCount,
        blueprintRecordRevision: 1,
        assessmentContractVersion: 'contract.v1',
        depth: 'working',
        equivalenceDescriptor: {
          operation: MATCHING_OPERATION,
          responseModality: 'keyed',
          criteriaDigest: await measurementDigest({ kind: 'keyed' }),
          thresholdVersion: 'threshold.v1',
        },
      } as unknown as Doc<'learnMeasurementFamilies'>
      const objective = {
        _id: `obj_${prefix}` as Id<'learnObjectives'>,
        title: 'Biochemical Catalysis',
        assessmentContract: MATCHING_RUBRIC,
      } as unknown as Doc<'learnObjectives'>
      return { sources, excerpts, family, objective }
    }

    // Case 1 (Astra exact counterexample): 1 singular-modal target + 3 plural non-modal siblings.
    // MUST fail closed cleanly and NEVER emit ungrammatical "The selective catalyst carry sodium ions".
    const modalPlusThreePlural = [
      'The selective catalyst can increase reaction speed across physiological thermal windows.',
      'Membrane channels carry sodium ions across polarized axonal membranes.',
      'Allosteric effectors modify catalytic turnover without occupying active pockets.',
      'Buffer solutions resist rapid pH shifts by neutralizing added strong acids or bases.',
    ]
    const fInsufficient = await buildFixtures(modalPlusThreePlural, 'f1_insuff', 2)
    const insufficientGen = await generateKeyedMeasurementFamily({
      family: fInsufficient.family,
      sources: fInsufficient.sources,
      keyedContext: {
        sourceWithdrawn: false,
        excerptOverflow: false,
        protocolMismatch: false,
        scoringBinding: null,
        objective: fInsufficient.objective,
        excerpts: fInsufficient.sources.map((source, idx) => ({ source, excerpt: fInsufficient.excerpts[idx]! })),
      },
    })
    expect(insufficientGen).toBeNull()

    // Stage 0 D1 regression: "shall" and "cannot" are also classified as modal/invariant and MUST fail closed!
    for (const extraModal of ['shall', 'cannot'] as const) {
      const extraModalPool = [
        `The selective catalyst ${extraModal} increase reaction speed across physiological thermal windows.`,
        ...modalPlusThreePlural.slice(1),
      ]
      const fExtraModal = await buildFixtures(extraModalPool, `f1_${extraModal}`, 2)
      expect(await generateKeyedMeasurementFamily({
        family: fExtraModal.family,
        sources: fExtraModal.sources,
        keyedContext: {
          sourceWithdrawn: false,
          excerptOverflow: false,
          protocolMismatch: false,
          scoringBinding: null,
          objective: fExtraModal.objective,
          excerpts: fExtraModal.sources.map((source, idx) => ({ source, excerpt: fExtraModal.excerpts[idx]! })),
        },
      })).toBeNull()
    }

    // Case 2: 1 modal proposition + 5 non-modal propositions -> skips modal target and emits 3
    // valid symmetric non-modal forms with zero modal giveaways and exact verb agreement.
    const modalPlusFiveNonModal = [
      ...modalPlusThreePlural,
      'A phosphatase complex catalyzes rapid hydrolysis of terminal phosphate groups.',
      'The anchoring subunit attaches regulatory domains to intracellular membranes.',
    ]
    const fSkipModal = await buildFixtures(modalPlusFiveNonModal, 'f1_skip', 3)
    const skippedModalGen = await generateKeyedMeasurementFamily({
      family: fSkipModal.family,
      sources: fSkipModal.sources,
      keyedContext: {
        sourceWithdrawn: false,
        excerptOverflow: false,
        protocolMismatch: false,
        scoringBinding: null,
        objective: fSkipModal.objective,
        excerpts: fSkipModal.sources.map((source, idx) => ({ source, excerpt: fSkipModal.excerpts[idx]! })),
      },
    })
    expect(skippedModalGen).not.toBeNull()
    expect(skippedModalGen!.members).toHaveLength(3)
    for (const member of skippedModalGen!.members) {
      const texts = (member.deliveredOptions ?? []).map(o => o.text)
      expect(texts).toHaveLength(4)
      for (const text of texts) {
        expect(text).not.toMatch(/^The selective catalyst\b/u)
        expect(text).not.toMatch(/\b(?:can|may|must|should|will|would|could|might)\b/iu)
        expect(text).not.toMatch(/^(?:The selective catalyst|A phosphatase complex|The anchoring subunit) (?:carry|modify|resist)\b/u)
      }
    }

    // Case 3: 5 modal propositions -> cross-pair symmetrically (all 4 options per form modal)
    // and verify every generated form passes sourceKey verification & family equivalence.
    const allModalClauses = [
      'The selective catalyst can increase reaction speed across physiological thermal windows.',
      'Membrane channels may carry sodium ions across polarized axonal membranes.',
      'Allosteric effectors must modify catalytic turnover without occupying active pockets.',
      'Buffer solutions should resist rapid pH shifts by neutralizing added strong acids or bases.',
      'A phosphatase complex will catalyze rapid hydrolysis of terminal phosphate groups.',
    ]
    const fAllModal = await buildFixtures(allModalClauses, 'f1_modal', 3)
    const allModalGen = await generateKeyedMeasurementFamily({
      family: fAllModal.family,
      sources: fAllModal.sources,
      keyedContext: {
        sourceWithdrawn: false,
        excerptOverflow: false,
        protocolMismatch: false,
        scoringBinding: null,
        objective: fAllModal.objective,
        excerpts: fAllModal.sources.map((source, idx) => ({ source, excerpt: fAllModal.excerpts[idx]! })),
      },
    })
    expect(allModalGen).not.toBeNull()
    expect(allModalGen!.members).toHaveLength(3)
    for (const member of allModalGen!.members) {
      const texts = (member.deliveredOptions ?? []).map(o => o.text)
      expect(texts).toHaveLength(4)
      for (const text of texts) {
        expect(text).toMatch(/\b(?:can|may|must|should|will|would|could|might)\b/iu)
      }
    }

    // Case 4: Verifier itself rejects an asymmetric modal-vs-non-modal ungrammatical option set
    // even with authentic recomputed digests.
    const modalSource = fInsufficient.sources[0]!
    const modalExcerpt = fInsufficient.excerpts[0]!
    const pinBase = {
      sourceSnapshotId: modalSource._id,
      sourceSnapshotRevision: 1,
      sourceRecordRevision: 1,
      sourceContentHash: modalSource.contentHash!,
      sourceRevision: 'source.v1',
      sourceExcerptId: modalExcerpt._id,
      excerptDigest: await measurementDigest(modalExcerpt.excerpt),
      locatorDigest: await measurementDigest(modalExcerpt.locator),
      supportRevision: 1,
      rightsStatus: 'permitted' as const,
      accessStatus: 'available' as const,
      conflictStatus: 'none' as const,
      entailment: 'entailed' as const,
      verifierVersion: 'verifier.v1',
      verifierModel: 'deterministic',
    }
    const modalSupport = { ...pinBase, supportDigest: await measurementDigest(pinBase) }
    const asymmetricMember = {
      formLabel: 'A' as const,
      reserve: false,
      prompt: 'In catalysis, which statement describes the selective catalyst?',
      declaredStimulus: 'Consider the selective catalyst in catalysis (series r1).',
      responseSpec: { kind: 'keyed' as const, version: 'response.v1', maxSelections: 1 },
      deliveredOptions: [
        { optionId: 'srv_opt_1', text: 'The selective catalyst can increase reaction speed across physiological thermal windows.' },
        { optionId: 'srv_opt_2', text: 'The selective catalyst carry sodium ions across polarized axonal membranes.' },
        { optionId: 'srv_opt_3', text: 'The selective catalyst modify catalytic turnover without occupying active pockets.' },
        { optionId: 'srv_opt_4', text: 'The selective catalyst resist rapid pH shifts by neutralizing added strong acids or bases.' },
      ],
      privateScoring: { kind: 'keyed' as const, acceptedSets: [['srv_opt_1']], normalizationVersion: 'normalize.v1' },
      referenceSolution: 'Key slot 1.',
      derivation: 'Derived from modal clause.',
      scoringBinding: DETERMINISTIC_BINDING,
      claims: (['stimulus', 'key', 'solution'] as const).map((part, order) => ({
        order,
        part,
        claim: `${part} bound to modal catalysis.`,
        revision: 1,
        supports: [modalSupport],
      })),
    }
    const asymItemDigest = await measurementDigest(measurementPromptDigestPayload({
      prompt: asymmetricMember.prompt,
      declaredStimulus: asymmetricMember.declaredStimulus,
      responseSpec: asymmetricMember.responseSpec,
      deliveredOptions: asymmetricMember.deliveredOptions,
    }))
    const asymScoringDigest = await measurementDigest({
      payload: asymmetricMember.privateScoring,
      referenceSolution: asymmetricMember.referenceSolution,
      derivation: asymmetricMember.derivation,
      scoringBinding: asymmetricMember.scoringBinding,
    })
    const asymClaimManifest = await Promise.all(asymmetricMember.claims.map(async c => ({
      ...c,
      claimDigest: await measurementDigest(c.claim),
    })))
    const asymSourceKeyDigest = await measurementDigest(asymClaimManifest)
    expect(await verifyKeyedSourceKey({
      member: asymmetricMember,
      itemDigest: asymItemDigest,
      scoringDigest: asymScoringDigest,
      sourceKeyDigest: asymSourceKeyDigest,
      excerpts: fInsufficient.excerpts,
      sources: fInsufficient.sources,
    })).toMatchObject({ decision: 'reject', coverage: 'complete' })
  })

  test('F3 P1 regression: withdrawing a distractor-only source fails closed after staging (validation/publication) AND after publication (enrollment/delivery)', async () => {
    vi.stubEnv('LEARN_V2_ENABLED', 'true')
    expect(vi.isMockFunction(measurementItemAdapters.generate)).toBe(false)
    expect(vi.isMockFunction(measurementItemAdapters.sourceKey)).toBe(false)

    const userId = OWNER.tokenIdentifier
    const now = Date.now()
    const fiveSources = [
      {
        externalKey: 'f3-distractor-1',
        url: 'https://enzyme-notes.example.invalid/f3-lifecycle/sec-1',
        locator: 'f3:sec-1',
        excerpt: 'Within the active thermal range, warming raises collision frequency between substrate and catalytic residues.',
      },
      {
        externalKey: 'f3-distractor-2',
        url: 'https://enzyme-notes.example.invalid/f3-lifecycle/sec-2',
        locator: 'f3:sec-2',
        excerpt: 'Above the upper thermal limit, non-covalent active-site bonds unfold into inactive conformations.',
      },
      {
        externalKey: 'f3-distractor-3',
        url: 'https://enzyme-notes.example.invalid/f3-lifecycle/sec-3',
        locator: 'f3:sec-3',
        excerpt: 'Competitive inhibitors bind directly to the active site and raise apparent Km without changing Vmax.',
      },
      {
        externalKey: 'f3-distractor-4',
        url: 'https://enzyme-notes.example.invalid/f3-lifecycle/sec-4',
        locator: 'f3:sec-4',
        excerpt: 'Allosteric effectors bind at regulatory sites and shift the enzyme between tense and relaxed states.',
      },
      {
        externalKey: 'f3-distractor-5',
        url: 'https://enzyme-notes.example.invalid/f3-lifecycle/sec-5',
        locator: 'f3:sec-5',
        excerpt: 'Buffer solutions resist rapid pH shifts by neutralizing added strong acids or bases.',
      },
    ] as const
    const distractorOnlyUrl = fiveSources[3].url

    const seedFiveSourceWorld = async () => {
      const t = convexTest(schema, modules)
      const owner = t.withIdentity(OWNER)
      await owner.mutation(api.users.upsertUser, {})
      await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: userId, enabled: true })
      const graph = await t.run(async (ctx) => {
        const folderId = await ctx.db.insert('folders', { userId, name: 'F3 Distractor Notes', documentCount: 0 })
        const learningVoidId = await ctx.db.insert('learningVoids', {
          userId, folderId, title: 'F3 Distractor Lifecycle', status: 'scheduled', revision: 2, createdAt: now, updatedAt: now,
        })
        const blueprintId = await ctx.db.insert('learnBlueprints', { userId, learningVoidId, revision: 1, createdAt: now })
        const blueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', {
          userId, learningVoidId, blueprintId, revision: 1, recordRevision: 1, status: 'accepted', acceptedAt: now, createdAt: now, updatedAt: now,
        })
        await ctx.db.patch(learningVoidId, { activeBlueprintRevisionId: blueprintRevisionId })
        const objectiveId = await ctx.db.insert('learnObjectives', {
          userId, blueprintRevisionId, order: 0, title: 'Enzyme Kinetics Lifecycle', depth: 'working', assessmentContract: MATCHING_RUBRIC,
        })
        const studyPlanId = await ctx.db.insert('studyPlans', { userId, learningVoidId, revision: 1, createdAt: now })
        const studyPlanRevisionId = await ctx.db.insert('studyPlanRevisions', {
          userId, learningVoidId, studyPlanId, revision: 1, recordRevision: 1, blueprintRevisionId, blueprintRecordRevision: 1,
          status: 'accepted', acceptedAt: now, timezone: 'UTC', createdAt: now, updatedAt: now,
        })
        await ctx.db.patch(studyPlanId, { activeRevisionId: studyPlanRevisionId })
        const studySessionId = await ctx.db.insert('studySessions', {
          userId, studyPlanRevisionId, primaryObjectiveId: objectiveId, status: 'planned', revision: 1, scheduledStartAt: now,
        })
        const snapshotIds: Id<'learnSourceSnapshots'>[] = []
        const excerptIds: Id<'learnSourceExcerpts'>[] = []
        for (const entry of fiveSources) {
          const contentHash = await measurementDigest(entry.excerpt)
          const committed = await commitVerifiedPublicAccess(ctx, {
            submitted: entry.url,
            fetched: entry.url,
            hash: contentHash,
            rightsProvenance: 'link_license',
            license: 'CC-BY-4.0',
            now,
            mode: 'admit',
          })
          if (committed.kind !== 'ok') {
            throw new Error(`commitVerifiedPublicAccess failed: ${committed.kind}`)
          }
          const identityId = await ctx.db.insert('learnSourceIdentities', {
            userId, learningVoidId, origin: 'user_url', externalKey: entry.externalKey, canonicalUrl: entry.url,
          })
          const snapId = await ctx.db.insert('learnSourceSnapshots', {
            userId, learningVoidId, blueprintRevisionId, sourceIdentityId: identityId, revision: 1, recordRevision: 1,
            status: 'user_accepted', effectiveStatus: 'user_accepted', rightsStatus: 'permitted', conflictStatus: 'clear',
            privateLocator: entry.url, contentHash, sourceRevision: 'source.v1',
            publicAccess: committed.publicAccess,
            publicRightsKey: committed.primaryRightsKey,
            publicRightsRevision: committed.primaryRightsRevision,
            createdAt: now,
          })
          const exId = await ctx.db.insert('learnSourceExcerpts', {
            userId, sourceSnapshotId: snapId, locator: entry.locator, excerpt: entry.excerpt, rightsStatus: 'permitted',
          })
          await ctx.db.insert('learnObjectiveSources', { userId, objectiveId, sourceSnapshotId: snapId, coverage: 'strong' })
          snapshotIds.push(snapId)
          excerptIds.push(exId)
        }
        await ctx.db.insert('learnAssessmentCatalogs', {
          userId, storageVersion: 'learn-v2.measurement-storage.v1', createdAt: now, catalogRevision: 1,
          instrumentationEpoch: 'synthetic.m4-06b-epoch.v1', historyCompleteness: 'prospective_complete',
          historyBasisVersion: 'synthetic.history.v1', historyCoverageWatermark: 'synthetic.coverage.v1',
          measurementCapability: { enabled: true },
        })
        return { learningVoidId, blueprintRevisionId, objectiveId, studySessionId, snapshotIds, excerptIds }
      })
      const descriptor = {
        operation: MATCHING_OPERATION,
        contentCoverage: 'Thermal enzyme kinetics',
        transferDemand: 'Novel temperature pairing',
        responseModality: 'keyed',
        scoreScale: 'percent_0_100',
        criteriaDigest: await measurementDigest({ kind: 'keyed' }),
        thresholdVersion: 'threshold.v1',
        rationale: 'F3 distractor dependency lifecycle fixture.',
        difficultyPrior: 'Provisional.',
      }
      return { t, owner, graph, descriptor }
    }

    // Case A: Withdraw distractor-only source (4th source) AFTER staging -> validation fails closed!
    const worldA = await seedFiveSourceWorld()
    const begunA = await worldA.t.mutation(commands.beginFamilyGeneration, {
      tokenIdentifier: userId, studySessionId: worldA.graph.studySessionId, expectedSessionRevision: 1,
      familyKey: 'f3-distractor-post-stage.v1', revision: 1, coreFormCount: 3, equivalenceVersion: 'equivalence.v1',
      equivalenceDescriptorJson: JSON.stringify(worldA.descriptor), idempotencyKey: 'f3-post-stage-001',
    })
    if (!begunA.leaseToken) throw new Error('Expected active lease for Case A')
    const leaseA = { tokenIdentifier: userId, jobId: begunA.jobId, leaseToken: begunA.leaseToken, expectedRevision: begunA.revision }
    const stagedA = await worldA.t.mutation(commands.generateFamilyCandidates, leaseA)
    expect(stagedA).toMatchObject({ status: 'quarantined', revision: 2 })
    if (!('revision' in stagedA)) throw new Error('Expected staged revision in Case A')

    // Confirm 4th source is strictly distractor-only (absent from all key claims, present in stimulus claims).
    const distractorOnlyExcerptIdA = String(worldA.graph.excerptIds[3]!)
    const supportAuditA = await worldA.t.run(async (ctx) => {
      const claims = await ctx.db.query('learnMeasurementClaims').collect()
      const supports = await ctx.db.query('learnMeasurementSupports').collect()
      const partByClaim = new Map(claims.map(c => [String(c._id), c.part]))
      const inKey = supports.some(s => partByClaim.get(String(s.claimId)) === 'key' && String(s.sourceExcerptId) === distractorOnlyExcerptIdA)
      const inStimulus = supports.some(s => partByClaim.get(String(s.claimId)) === 'stimulus' && String(s.sourceExcerptId) === distractorOnlyExcerptIdA)
      return { inKey, inStimulus }
    })
    expect(supportAuditA).toEqual({ inKey: false, inStimulus: true })

    // Canonically withdraw distractor-only source 4 after staging -> validateFamily MUST fail closed!
    await worldA.t.run(async (ctx) => {
      await withdrawObservedPublicAccess(ctx, { urls: [distractorOnlyUrl], reason: 'noarchive', now: now + 5_000 })
    })
    const validatedA = await worldA.t.mutation(commands.validateFamily, { ...leaseA, expectedRevision: stagedA.revision })
    expect(validatedA).toMatchObject({ status: 'quarantined', reasonCode: 'evidence_unavailable' })
    const familyAfterA = await worldA.t.run(ctx => ctx.db.get(begunA.familyId))
    expect(familyAfterA).toMatchObject({ status: 'quarantined', reasonCode: 'evidence_unavailable' })

    // Case A2: Withdraw distractor-only source AFTER validation (before publication) -> publishFamily fails closed!
    const worldA2 = await seedFiveSourceWorld()
    const begunA2 = await worldA2.t.mutation(commands.beginFamilyGeneration, {
      tokenIdentifier: userId, studySessionId: worldA2.graph.studySessionId, expectedSessionRevision: 1,
      familyKey: 'f3-distractor-post-validate.v1', revision: 1, coreFormCount: 3, equivalenceVersion: 'equivalence.v1',
      equivalenceDescriptorJson: JSON.stringify(worldA2.descriptor), idempotencyKey: 'f3-post-validate-001',
    })
    if (!begunA2.leaseToken) throw new Error('Expected active lease for Case A2')
    const leaseA2 = { tokenIdentifier: userId, jobId: begunA2.jobId, leaseToken: begunA2.leaseToken, expectedRevision: begunA2.revision }
    const stagedA2 = await worldA2.t.mutation(commands.generateFamilyCandidates, leaseA2)
    if (!('revision' in stagedA2)) throw new Error('Expected staged revision in Case A2')
    const validatedA2 = await worldA2.t.mutation(commands.validateFamily, { ...leaseA2, expectedRevision: stagedA2.revision })
    expect(validatedA2).toMatchObject({ status: 'validated', evidenceStatus: 'validated_inventory' })
    if (!('revision' in validatedA2)) throw new Error('Expected validated revision in Case A2')

    await worldA2.t.run(async (ctx) => {
      await ctx.db.patch(worldA2.graph.snapshotIds[3]!, { rightsStatus: 'prohibited' })
    })
    const publishedA2 = await worldA2.t.mutation(commands.publishFamily, { ...leaseA2, expectedRevision: validatedA2.revision })
    expect(publishedA2).toMatchObject({ status: 'quarantined', reasonCode: 'evidence_unavailable' })

    // Case B: Publish cleanly, enroll + grant cold opportunity, then withdraw distractor-only source
    // AFTER publication -> delivery AND fresh enrollment MUST fail closed with evidence_unavailable!
    const worldB = await seedFiveSourceWorld()
    const begunB = await worldB.t.mutation(commands.beginFamilyGeneration, {
      tokenIdentifier: userId, studySessionId: worldB.graph.studySessionId, expectedSessionRevision: 1,
      familyKey: 'f3-distractor-post-publish.v1', revision: 1, coreFormCount: 3, equivalenceVersion: 'equivalence.v1',
      equivalenceDescriptorJson: JSON.stringify(worldB.descriptor), idempotencyKey: 'f3-post-publish-001',
    })
    if (!begunB.leaseToken) throw new Error('Expected active lease for Case B')
    const leaseB = { tokenIdentifier: userId, jobId: begunB.jobId, leaseToken: begunB.leaseToken, expectedRevision: begunB.revision }
    const stagedB = await worldB.t.mutation(commands.generateFamilyCandidates, leaseB)
    if (!('revision' in stagedB)) throw new Error('Expected staged revision in Case B')
    const validatedB = await worldB.t.mutation(commands.validateFamily, { ...leaseB, expectedRevision: stagedB.revision })
    if (!('revision' in validatedB)) throw new Error('Expected validated revision in Case B')
    const publishedB = await worldB.t.mutation(commands.publishFamily, { ...leaseB, expectedRevision: validatedB.revision })
    expect(publishedB).toMatchObject({ status: 'published', familyId: begunB.familyId, evidenceStatus: 'validated_inventory' })

    const enrolledB = await worldB.owner.mutation(measurement.enrollProspect, {
      studySessionId: worldB.graph.studySessionId, familyId: begunB.familyId, entryPoint: 'today',
    })
    expect(enrolledB).toMatchObject({ status: 'admitted' })
    if (!enrolledB.assignmentId) throw new Error('Expected admitted assignmentId in Case B')
    const oppB = await worldB.t.run(ctx =>
      ctx.db.query('learnAssessmentOpportunities')
        .withIndex('by_userId_and_assignmentId_and_horizonDays', q =>
          q.eq('userId', userId).eq('assignmentId', enrolledB.assignmentId!).eq('horizonDays', undefined))
        .unique(),
    )
    if (!oppB) throw new Error('Expected cold opportunity in Case B')
    const refB = { version: LEARN_V2_PUBLIC_API_VERSION, assessmentOpportunityId: oppB._id }
    expect(await worldB.owner.mutation(api.learnV2Assessments.grantAssessmentDelivery, {
      ...refB, expectedRevision: oppB.revision, idempotencyKey: 'm4_06b_f3_grant_cold_0001',
    })).toMatchObject({ status: 'granted', phase: 'test_open' })
    expect(await worldB.owner.query(api.learnV2Assessments.getAssessment, refB)).toMatchObject({
      status: 'delivered',
      phase: 'test_open',
    })

    // Now canonically withdraw distractor-only source 4 AFTER publication!
    await worldB.t.run(async (ctx) => {
      await withdrawObservedPublicAccess(ctx, { urls: [distractorOnlyUrl], reason: 'noarchive', now: now + 10_000 })
    })

    // Family loading, delivery projection, and delivery mutation ALL fail closed on worldB!
    await expect(worldB.t.query(commands.getValidatedFamily, {
      tokenIdentifier: userId, familyId: begunB.familyId,
    })).rejects.toThrow(/evidence_unavailable/)
    expect(await worldB.owner.query(api.learnV2Assessments.getAssessment, refB)).toMatchObject({
      status: 'unavailable',
      reasonCodes: ['evidence_unavailable'],
    })
    const deliveryAfterWithdraw = await worldB.owner.mutation(api.learnV2Assessments.getAssessmentDelivery, {
      ...refB, idempotencyKey: 'm4_06b_f3_delivery_after_0001',
    })
    expect(deliveryAfterWithdraw.value).toMatchObject({
      status: 'unavailable',
      reasonCodes: ['evidence_unavailable'],
    })

    // Case B2: Fresh enrollment on a published family whose distractor-only source is withdrawn
    // AFTER publication (before enrollment) MUST fail closed with evidence_unavailable!
    const worldC = await seedFiveSourceWorld()
    const begunC = await worldC.t.mutation(commands.beginFamilyGeneration, {
      tokenIdentifier: userId, studySessionId: worldC.graph.studySessionId, expectedSessionRevision: 1,
      familyKey: 'f3-distractor-post-publish-enroll.v1', revision: 1, coreFormCount: 3, equivalenceVersion: 'equivalence.v1',
      equivalenceDescriptorJson: JSON.stringify(worldC.descriptor), idempotencyKey: 'f3-post-publish-enroll-001',
    })
    if (!begunC.leaseToken) throw new Error('Expected active lease for Case B2')
    const leaseC = { tokenIdentifier: userId, jobId: begunC.jobId, leaseToken: begunC.leaseToken, expectedRevision: begunC.revision }
    const stagedC = await worldC.t.mutation(commands.generateFamilyCandidates, leaseC)
    if (!('revision' in stagedC)) throw new Error('Expected staged revision in Case B2')
    const validatedC = await worldC.t.mutation(commands.validateFamily, { ...leaseC, expectedRevision: stagedC.revision })
    if (!('revision' in validatedC)) throw new Error('Expected validated revision in Case B2')
    const publishedC = await worldC.t.mutation(commands.publishFamily, { ...leaseC, expectedRevision: validatedC.revision })
    expect(publishedC).toMatchObject({ status: 'published', familyId: begunC.familyId, evidenceStatus: 'validated_inventory' })

    await worldC.t.run(async (ctx) => {
      await withdrawObservedPublicAccess(ctx, { urls: [distractorOnlyUrl], reason: 'noarchive', now: now + 15_000 })
    })
    const enrollAfterWithdraw = await worldC.owner.mutation(measurement.enrollProspect, {
      studySessionId: worldC.graph.studySessionId, familyId: begunC.familyId, entryPoint: 'today',
    })
    expect(enrollAfterWithdraw.status).toBe('not_admitted')
    expect(enrollAfterWithdraw.reasonCodes).toContain('evidence_unavailable')
  })

  test('M4 Exit P1-A regression: canonical comparisons preserve direction and recognize inversions', () => {
    // 1. Direct canonicalization & non-multiplier false-positive invariants
    expect(extractDirectedComparisons('The enzyme remains active at pH > 7 inside alkaline buffers.')[0]?.canonical).toBe('7 < ph')
    expect(extractDirectedComparisons('The enzyme remains active at 7 < pH inside alkaline buffers.')[0]?.canonical).toBe('7 < ph')
    expect(extractDirectedComparisons('The enzyme remains active at 7.0 < pH inside alkaline buffers.')[0]?.canonical).toBe('7 < ph')
    expect(extractDirectedComparisons('The enzyme remains active at 7 > pH inside alkaline buffers.')[0]?.canonical).toBe('ph < 7')
    expect(extractDirectedComparisons('The enzyme remains active at pH < 7 inside alkaline buffers.')[0]?.canonical).toBe('ph < 7')
    expect(extractDirectedComparisons('The enzyme remains active at pH >= 7 inside alkaline buffers.')[0]?.canonical).toBe('7 <= ph')
    expect(extractDirectedComparisons('The enzyme remains active at 7 <= pH inside alkaline buffers.')[0]?.canonical).toBe('7 <= ph')
    expect(extractDirectedComparisons('The enzyme remains active at pH = 7 inside alkaline buffers.')[0]?.canonical).toBe('7 = ph')
    expect(extractDirectedComparisons('The enzyme remains active at 7 = pH inside alkaline buffers.')[0]?.canonical).toBe('7 = ph')
    expect(extractDirectedComparisons('The enzyme remains active at pH != 7 inside alkaline buffers.')[0]?.canonical).toBe('7 != ph')
    expect(extractDirectedComparisons('The enzyme remains active at 7 ≠ pH inside alkaline buffers.')[0]?.canonical).toBe('7 != ph')
    expect(extractDirectedComparisons('The enzyme remains active when pH is greater than 7 inside alkaline buffers.')[0]?.canonical).toBe('7 < ph')
    expect(extractDirectedComparisons('The enzyme remains active when 7 is less than pH inside alkaline buffers.')[0]?.canonical).toBe('7 < ph')
    expect(extractDirectedComparisons('The enzyme remains active when 7 is greater than pH inside alkaline buffers.')[0]?.canonical).toBe('ph < 7')
    // Non-multiplier *-fold biology/engineering words MUST NOT false-trigger productive multiplier detection.
    expect([...collectMagnitudeSpecificConcepts('Above the upper thermal limit, non-covalent active-site bonds unfold, refold, and leave the scaffold intact.')]).toEqual([])
  })

  type DelayedWorld = Pick<Awaited<ReturnType<typeof setupKeyedFamily>>, 't' | 'owner'> & {
    familyId: Id<'learnMeasurementFamilies'>
    assignmentId: Id<'learnMeasurementAssignments'>
  }

  // Simulate an already-open v1 publication with a historical approval. Keep
  // the publication, allocation and Today bindings consistent so a stale
  // digest cannot masquerade as rejection of an unsupported answer.
  async function storedLegacyAlternative({ t, familyId, assignmentId }: DelayedWorld, row: Doc<'learnAssessmentOpportunities'>, text: string) {
    await t.run(async ctx => {
      const { userId } = row
      const assignment = await ctx.db.get(assignmentId)
      const family = await ctx.db.get(familyId)
      const ledger = await readTodayAdmissionLedger(ctx, userId)
      if (assignment?.status !== 'admitted' || assignment.allocation.kind !== 'three_case' || !family?.validationId
        || row.assessmentPins.kind !== 'measurement' || row.contextPins.kind !== 'session' || !ledger) throw new Error('Invalid delayed fixture')
      const { learningVoidId, blueprintRevisionId, objectiveId, blueprintRecordRevision, assessmentContractVersion, assessmentContractDigest, depth } = family
      const scope = { learningVoidId, blueprintRevisionId, objectiveId, blueprintRecordRevision, assessmentContractVersion, assessmentContractDigest, depth }
      const publication = async () => {
        const items = await ctx.db.query('learnMeasurementItems').withIndex('by_userId_and_familyId_and_familyRevision_and_formLabel', q =>
          q.eq('userId', userId).eq('familyId', familyId).eq('familyRevision', family.revision)).take(7)
        const members = await Promise.all(items.map(async item => {
          const studyCase = (await ctx.db.get(item.caseId))!
          return { itemId: item._id, revision: item.revision, caseId: item.caseId, formLabel: item.formLabel, reserve: item.reserve,
            prompt: item.promptDigest, scoring: item.scoringSpecDigest, supports: item.supportManifestDigest, generator: item.generatorVersion, input: item.inputDigest,
            scenario: studyCase.scenarioFingerprint, solution: studyCase.solutionFingerprint, identity: studyCase.identityPolicyVersion }
        }))
        return measurementDigest({ scope, revision: family.revision, equivalenceVersion: family.equivalenceVersion,
          descriptor: family.equivalenceDescriptor, coreFormCount: family.coreFormCount, validator: measurementItemAdapters.version,
          novelty: MEASUREMENT_NOVELTY_VERSION, members })
      }
      const original = await publication()
      expect((await ctx.db.get(family.validationId))?.subjectDigest).toBe(original)
      const item = (await ctx.db.get(row.assessmentPins.itemPins.itemId))!
      expect(item.generatorVersion).toBe('learn-v2.keyed-source-grounded.v1')
      const deliveredOptions = item.deliveredOptions!.map(option =>
        option.text.includes('reduces nitrogen uptake') ? { ...option, text } : option)
      expect(deliveredOptions.map(option => option.text)).toContain(text)
      const promptDigest = await measurementDigest(measurementPromptDigestPayload({
        prompt: item.prompt!, declaredStimulus: item.declaredStimulus ?? null, responseSpec: item.responseSpec, deliveredOptions,
      }))
      await ctx.db.patch(item._id, { deliveredOptions, promptDigest })
      const subjectDigest = await publication()
      expect(subjectDigest).not.toBe(original)
      for (const validation of await ctx.db.query('learnMeasurementValidations').take(40)) {
        if (validation.subjectDigest === original) await ctx.db.patch(validation._id, { subjectDigest })
      }
      const itemPins = { ...row.assessmentPins.itemPins, promptDigest }
      const assessmentPins = { ...row.assessmentPins, itemPins }
      await ctx.db.patch(row._id, { assessmentPins })
      await ctx.db.patch(assignmentId, { allocation: { ...assignment.allocation, day7: itemPins } })
      const { sessionRevision: _revision, ...binding } = row.contextPins
      const bindingDigest = await privacyDigest([binding, learningVoidId, blueprintRevisionId, blueprintRecordRevision,
        objectiveId, assessmentContractDigest, assessmentPins, row.purpose, row.scoringBinding, row.originalSlot,
        row.replacesOpportunityId ?? null, row.replacementReason ?? null])
      await ctx.db.patch(ledger._id, { entries: ledger.entries.map(entry => entry.opportunityId === row._id ? { ...entry, bindingDigest } : entry) })
    })
  }

  async function addFixtureSource(ctx: MutationCtx, scope: Pick<Doc<'learnMeasurementFamilies'>, 'userId' | 'learningVoidId' | 'blueprintRevisionId' | 'objectiveId'>,
    entry: { externalKey: string, url: string, locator: string, excerpt: string }, marked: boolean) {
    const { userId, learningVoidId, blueprintRevisionId, objectiveId } = scope
    const now = Date.now()
    const contentHash = await measurementDigest(entry.excerpt)
    const authority = marked && await commitVerifiedPublicAccess(ctx, {
      submitted: entry.url, fetched: entry.url, hash: contentHash, rightsProvenance: 'link_license', license: 'CC-BY-4.0', mode: 'admit', now,
    })
    if (authority && authority.kind !== 'ok') throw new Error('Missing source authority')
    const sourceIdentityId = await ctx.db.insert('learnSourceIdentities', {
      userId, learningVoidId, origin: 'user_url', externalKey: entry.externalKey, canonicalUrl: entry.url,
    })
    const sourceSnapshotId = await ctx.db.insert('learnSourceSnapshots', {
      userId, learningVoidId, blueprintRevisionId, sourceIdentityId, revision: 1, recordRevision: 1,
      status: 'user_accepted', effectiveStatus: 'user_accepted', rightsStatus: 'permitted', conflictStatus: 'clear',
      privateLocator: entry.url, contentHash, sourceRevision: 'source.v1', createdAt: now,
      ...(authority && { publicAccess: authority.publicAccess, publicRightsKey: authority.primaryRightsKey, publicRightsRevision: authority.primaryRightsRevision }),
    })
    await ctx.db.insert('learnSourceExcerpts', {
      userId, sourceSnapshotId, locator: entry.locator, excerpt: entry.excerpt, rightsStatus: 'permitted',
    })
    await ctx.db.insert('learnObjectiveSources', { userId, objectiveId, sourceSnapshotId, coverage: 'strong' })
    return sourceSnapshotId
  }

  const delayedCases = [
    'valid', 'legacy-opposite', 'legacy-unsupported', 'before-opening', 'after-opening', 'after-grant', 'extra-excerpt', 'extra-after-grant', 'withdraw-marked',
  ] as const
  type DelayedCase = typeof delayedCases[number]

  async function verifyDelayed(world: DelayedWorld, scenario: DelayedCase) {
    const { t, owner, familyId, assignmentId } = world
    const userId = OWNER.tokenIdentifier
    const ordinary = () => t.query(commands.getValidatedFamily, { tokenIdentifier: userId, familyId })
    const locate = async () => (await t.run(ctx => ctx.db.query('learnAssessmentOpportunities')
      .withIndex('by_userId_and_assignmentId_and_horizonDays', q =>
        q.eq('userId', userId).eq('assignmentId', assignmentId).eq('horizonDays', 7)).unique()))!
    const day7 = await locate()
    const ref = { version: LEARN_V2_PUBLIC_API_VERSION, assessmentOpportunityId: day7._id }
    const newSource = () => t.run(async ctx => {
      // This explicitly supports a distractor, without touching any existing item pin.
      const id = await addFixtureSource(ctx, day7, {
        externalKey: 'extra', url: 'https://enzyme-notes.example.invalid/p1a/extra', locator: 'extra',
        excerpt: 'The supplement reduces nitrogen uptake across the root surface.',
      }, true)
      expect((await ctx.db.query('learnMeasurementSupports').take(100)).some(s => s.sourceSnapshotId === id)).toBe(false)
    })
    expect((await ordinary()).members).toHaveLength(3)
    if (scenario === 'before-opening') await newSource()
    vi.setSystemTime(day7.openAt! + 1000)
    const materialize = makeFunctionReference<'mutation', { userId: string, through: number }>('learnV2MeasurementDueWork:materializeDelayedCheckEligibility')
    await t.mutation(materialize, { userId, through: Date.now() })
    const row = await locate()
    const admission = () => t.run(async ctx => readTodayAdmission(ctx, userId, (await ctx.db.get(row._id))!))
    const presented = async () => {
      const today = await owner.query(api.learnV2Today.getToday, {})
      return 'admittedChecks' in today && !!today.admittedChecks?.some(entry => entry.assessmentOpportunityId === row._id)
    }
    if (scenario === 'before-opening') {
      await expect(ordinary()).rejects.toThrow('evidence_unavailable')
      expect.soft(row.todayAdmission).not.toBe('open')
      expect.soft((await admission()).entry).toBeNull()
      expect.soft(await presented()).toBe(false)
      return
    }
    expect(row).toMatchObject({ todayAdmission: 'open', phase: 'ready' })
    expect((await admission()).entry).not.toBeNull()
    expect(await presented()).toBe(true)
    const grant = () => owner.mutation(api.learnV2Assessments.grantAssessmentDelivery, {
      ...ref, expectedRevision: row.revision, idempotencyKey: 'paired-day7-grant-001',
    })
    const read = () => owner.query(api.learnV2Assessments.getAssessment, ref)
    const deliver = () => owner.mutation(api.learnV2Assessments.getAssessmentDelivery, { ...ref, idempotencyKey: 'paired-day7-read-001' })
    const reused = ['valid', 'after-grant', 'extra-after-grant', 'withdraw-marked'].includes(scenario)
    if (reused) {
      expect(await grant()).toMatchObject({ status: 'granted' })
      expect(await read()).toMatchObject({ status: 'delivered', deliveredOptions: expect.arrayContaining([
        expect.objectContaining({ text: 'The supplement reduces nitrogen uptake across the root surface.' }),
      ]) })
      expect((await deliver()).value?.status).toBe('delivered')
      expect((await locate()).phase).toBe('test_open')
    }
    const opposite = 'The supplement increases oxygen transport through cell membranes.'
    if (scenario === 'legacy-opposite' || scenario === 'legacy-unsupported') {
      await storedLegacyAlternative(world, row, scenario === 'legacy-opposite' ? opposite : 'The supplement reduces starch release from storage granules.')
    } else if (scenario === 'after-opening' || scenario === 'after-grant') await newSource()
    else if (scenario.startsWith('extra-') || scenario === 'withdraw-marked') {
      vi.setSystemTime(Date.now() + 1000)
      const affectedId = await t.run(async ctx => {
        const source = (await ctx.db.query('learnSourceSnapshots').take(8)).find(s => s.privateLocator?.endsWith('/sec-2'))!
        if (row.assessmentPins.kind !== 'measurement') throw new Error('Missing day 7 item')
        const { itemId } = row.assessmentPins.itemPins
        const supports = await ctx.db.query('learnMeasurementSupports').take(100)
        expect(supports.some(s => s.itemId === itemId && s.sourceSnapshotId === source._id)).toBe(true)
        if (scenario.startsWith('extra-')) {
          const id = await ctx.db.insert('learnSourceExcerpts', { userId, sourceSnapshotId: source._id, locator: 'added paragraph',
            excerpt: 'The supplement reduces water loss during extended drought conditions.', rightsStatus: 'permitted' })
          expect(supports.some(s => s.sourceExcerptId === id)).toBe(false)
        } else {
          expect(source.publicAccess).toBeDefined()
          await withdrawObservedPublicAccess(ctx, { urls: [source.privateLocator!], reason: 'noarchive', now: Date.now() })
        }
        return source._id
      })
      await expect.soft(t.run(ctx => sourceBodyAvailable(ctx, userId, affectedId))).resolves.toBe(false)
      await expect.soft(t.run(ctx => retainedSourceExcerpt(ctx, userId, affectedId))).resolves.toBeNull()
    }
    const valid = scenario === 'valid' || scenario === 'legacy-opposite'
    if (valid) expect((await ordinary()).members).toHaveLength(3)
    else await expect(ordinary()).rejects.toThrow(scenario === 'legacy-unsupported' ? 'source_key_coverage_unknown' : 'evidence_unavailable')
    const decision = await admission()
    expect.soft(!!decision.entry).toBe(valid)
    expect.soft(decision.reason).toBe(valid ? null : 'evidence_unavailable')
    expect.soft(await presented()).toBe(valid)
    // An earlier receipt or open grant must not return a stale decision or payload.
    expect.soft((await grant()).status).toBe(valid ? 'granted' : 'unavailable')
    // The read-only endpoint must route a refusal on a previously granted
    // check through the existing interruption-recording mutation.
    const mustRecord = reused && !valid
    if (mustRecord) await expect.soft(read()).rejects.toMatchObject({
      data: { code: 'help_delivery_required', admission: { status: 'denied', reasonCode: 'unavailable' } },
    })
    const values = mustRecord ? [] : [await read()]
    const mutation = (await deliver()).value
    for (const value of [...values, mutation]) {
      expect.soft(value?.status).toBe(valid ? 'delivered' : 'unavailable')
      if (!valid) {
        expect.soft(value).not.toHaveProperty('deliveredOptions')
        expect.soft(value).not.toHaveProperty('prompt')
      } else if (value?.status === 'delivered') {
        expect(value.deliveredOptions).toHaveLength(4)
        if (scenario === 'legacy-opposite') expect(value.deliveredOptions?.map(opt => opt.text)).toContain(opposite)
      }
    }
  }

  function registeredValidationFixture() {
    vi.stubEnv('LEARN_V2_ENABLED', 'true')
    expect(vi.isMockFunction(measurementItemAdapters.generate)).toBe(false)
    expect(vi.isMockFunction(measurementItemAdapters.sourceKey)).toBe(false)
    expect(vi.isMockFunction(measurementItemAdapters.harness)).toBe(false)

    const userId = OWNER.tokenIdentifier
    const now = Date.now()
    const baseSources = [
      {
        externalKey: 'p1a-src-1',
        url: 'https://enzyme-notes.example.invalid/p1a/sec-1',
        locator: 'p1a:sec-1',
        excerpt: 'The enzyme remains active at pH > 7 inside alkaline cytosolic buffers.',
      },
      {
        externalKey: 'p1a-src-2',
        url: 'https://enzyme-notes.example.invalid/p1a/sec-2',
        locator: 'p1a:sec-2',
        excerpt: 'Warming raises collision frequency inside the active thermal range.',
      },
      {
        externalKey: 'p1a-src-3',
        url: 'https://enzyme-notes.example.invalid/p1a/sec-3',
        locator: 'p1a:sec-3',
        excerpt: 'Competitive inhibitors bind directly to the active site and raise apparent Km without changing Vmax.',
      },
      {
        externalKey: 'p1a-src-4',
        url: 'https://enzyme-notes.example.invalid/p1a/sec-4',
        locator: 'p1a:sec-4',
        excerpt: 'Allosteric effectors bind at regulatory sites and shift the enzyme between tense and relaxed states.',
      },
      {
        externalKey: 'p1a-src-5',
        url: 'https://enzyme-notes.example.invalid/p1a/sec-5',
        locator: 'p1a:sec-5',
        excerpt: 'Buffer solutions resist rapid pH shifts by neutralizing added strong acids or bases.',
      },
    ] as const

    // Stage a real family. Inspect its offered choices or rewrite one choice with
    // a recomputed prompt digest, then validate through the registered command.
    const validateChoices = async (input: {
      readonly suffix: string
      readonly factual?: boolean
      readonly forceMatching?: boolean
      readonly expectNoItems?: boolean
      readonly threeForms?: boolean
      readonly legacy?: boolean
      readonly scoreWrong?: boolean
      readonly delayed?: DelayedCase
      readonly scoreMatching?: { text: string, expected: 0 | 100 }
      readonly change?: 'prompt' | 'stimulus' | 'evidence' | 'swap' | 'version'
      readonly sources?: ReadonlyArray<{ readonly externalKey: string, readonly url: string, readonly locator: string, readonly excerpt: string }>
      readonly matchOriginalSubstring: string
      readonly replacementAcceptedText?: string
      readonly replacementDistractor?: string
      readonly inspectDistractors?: (choices: readonly string[]) => void
    }) => {
      const sourceEntries = input.sources ?? baseSources
      const t = convexTest(schema, modules)
      const owner = t.withIdentity(OWNER)
      await owner.mutation(api.users.upsertUser, {})
      await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: userId, enabled: true })

      const studySessionId = await t.run(async (ctx) => {
        const folderId = await ctx.db.insert('folders', { userId, name: `P1A ${input.suffix}`, documentCount: 0 })
        const learningVoidId = await ctx.db.insert('learningVoids', {
          userId, folderId, title: `P1A Void ${input.suffix}`, status: 'scheduled', revision: 2, createdAt: now, updatedAt: now,
        })
        const blueprintId = await ctx.db.insert('learnBlueprints', { userId, learningVoidId, revision: 1, createdAt: now })
        const blueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', {
          userId, learningVoidId, blueprintId, revision: 1, recordRevision: 1, status: 'accepted', acceptedAt: now, createdAt: now, updatedAt: now,
        })
        await ctx.db.patch(learningVoidId, { activeBlueprintRevisionId: blueprintRevisionId })
        const objectiveId = await ctx.db.insert('learnObjectives', {
          userId, blueprintRevisionId, order: 0, title: 'Enzyme Kinetics Quantitative', depth: 'working', assessmentContract: input.factual ? RUBRIC : MATCHING_RUBRIC,
        })
        const studyPlanId = await ctx.db.insert('studyPlans', { userId, learningVoidId, revision: 1, createdAt: now })
        const studyPlanRevisionId = await ctx.db.insert('studyPlanRevisions', {
          userId, learningVoidId, studyPlanId, revision: 1, recordRevision: 1, blueprintRevisionId, blueprintRecordRevision: 1,
          status: 'accepted', acceptedAt: now, timezone: 'UTC', createdAt: now, updatedAt: now,
        })
        await ctx.db.patch(studyPlanId, { activeRevisionId: studyPlanRevisionId })
        const sessId = await ctx.db.insert('studySessions', {
          userId, studyPlanRevisionId, primaryObjectiveId: objectiveId, status: 'planned', revision: 1, scheduledStartAt: now,
        })
        for (const entry of sourceEntries) {
          await addFixtureSource(ctx, { userId, learningVoidId, blueprintRevisionId, objectiveId }, entry, !!input.delayed)
        }
        await ctx.db.insert('learnAssessmentCatalogs', {
          userId, storageVersion: 'learn-v2.measurement-storage.v1', createdAt: now, catalogRevision: 1,
          instrumentationEpoch: 'synthetic.m4-06b-epoch.v1', historyCompleteness: 'prospective_complete',
          historyBasisVersion: 'synthetic.history.v1', historyCoverageWatermark: 'synthetic.coverage.v1',
          measurementCapability: { enabled: true },
        })
        return sessId
      })

      const descriptor = {
        operation: input.factual && !input.forceMatching ? 'Select quantitative mechanism' : MATCHING_OPERATION,
        contentCoverage: 'Enzyme Kinetics Quantitative',
        transferDemand: 'Quantitative threshold and scaling',
        responseModality: 'keyed',
        scoreScale: 'percent_0_100',
        criteriaDigest: await measurementDigest({ kind: 'keyed' }),
        thresholdVersion: 'threshold.v1',
        rationale: 'P1-A registered validation fixture.',
        difficultyPrior: 'Provisional.',
      }
      const begun = await t.mutation(commands.beginFamilyGeneration, {
        tokenIdentifier: userId, studySessionId, expectedSessionRevision: 1,
        familyKey: `m4-p1a.${input.suffix}.v1`, revision: 1, equivalenceVersion: 'equivalence.v1',
        coreFormCount: input.threeForms || input.scoreWrong || input.scoreMatching || input.delayed ? 3 : 2,
        equivalenceDescriptorJson: JSON.stringify(descriptor), idempotencyKey: `m4-p1a-${input.suffix}`,
      })
      if (!begun.leaseToken) throw new Error(`Expected active lease for ${input.suffix}`)
      const leaseArgs = { tokenIdentifier: userId, jobId: begun.jobId, leaseToken: begun.leaseToken, expectedRevision: begun.revision }
      const staged = await t.mutation(commands.generateFamilyCandidates, leaseArgs)
      if (input.expectNoItems) {
        expect(await t.run(ctx => ctx.db.query('learnMeasurementItems').take(1))).toEqual([])
        return staged
      }
      expect(staged).toMatchObject({ status: 'quarantined', revision: 2 })
      if (!('revision' in staged)) throw new Error(`Expected staged revision for ${input.suffix}`)

      await t.run(async (ctx) => {
        const items = await ctx.db.query('learnMeasurementItems')
          .withIndex('by_userId_and_familyId_and_familyRevision_and_formLabel', q =>
            q.eq('userId', userId).eq('familyId', begun.familyId))
          .take(7)
        let patched = false
        for (const item of items) {
          if (input.legacy) await ctx.db.patch(item._id, { generatorVersion: 'learn-v2.keyed-source-grounded.v1' })
          const spec = await ctx.db.get(item.scoringSpecId!)
          if (!spec?.payload || spec.payload.kind !== 'keyed' || !item.deliveredOptions) continue
          const acceptedId = spec.payload.acceptedSets[0]?.[0]
          const acceptedOpt = item.deliveredOptions.find(opt => opt.optionId === acceptedId)
          if (!acceptedOpt || !acceptedOpt.text.includes(input.matchOriginalSubstring)) continue
          expect(item.deliveredOptions).toHaveLength(4)
          expect(item.prompt!.includes('assigned sources explicitly pair')).toBe(!input.factual)
          const distractors = item.deliveredOptions.filter(opt => opt.optionId !== acceptedId)
          input.inspectDistractors?.(distractors.map(opt => opt.text))
          const replacement = input.replacementDistractor ?? input.replacementAcceptedText
          patched = true
          if (input.change === 'evidence') {
            const rows = await ctx.db.query('learnSourceExcerpts').take(8)
            await ctx.db.insert('learnSourceExcerpts', {
              userId, sourceSnapshotId: rows.at(-1)!.sourceSnapshotId, locator: 'new paragraph',
              excerpt: 'Warming remains active at pH > 7 inside alkaline cytosolic buffers.', rightsStatus: 'permitted',
            })
            continue
          }
          if (!input.change && replacement === undefined) continue
          const target = input.replacementDistractor === undefined
            ? acceptedOpt
            : (distractors.find(option => option.text === replacement) ?? distractors[0]!)
          const updatedOptions = item.deliveredOptions.map(opt =>
            opt.optionId === target.optionId && replacement !== undefined ? { ...opt, text: replacement } : { ...opt },
          )
          if (input.change === 'swap') {
            const others = updatedOptions.filter(opt => opt.optionId !== acceptedId)
            others[0]!.text = distractors[1]!.text
            others[1]!.text = distractors[0]!.text
          }
          const prompt = input.change === 'prompt' ? 'Which statement describes the enzyme?' : item.prompt!
          const declaredStimulus = input.change === 'stimulus' ? 'Evaluate the factual claim.' : item.declaredStimulus
          const responseSpec = input.change === 'version' ? { ...item.responseSpec, version: 'learn-v2.keyed-response.v1' } : item.responseSpec
          const updatedPromptDigest = await measurementDigest(measurementPromptDigestPayload({
            prompt,
            declaredStimulus: declaredStimulus ?? null,
            responseSpec,
            deliveredOptions: updatedOptions,
          }))
          await ctx.db.patch(item._id, {
            prompt, declaredStimulus, responseSpec,
            deliveredOptions: updatedOptions,
            promptDigest: updatedPromptDigest,
          })
        }
        if (!patched) {
          throw new Error(`Did not find staged accepted option matching "${input.matchOriginalSubstring}" for ${input.suffix}`)
        }
      })

      const validated = await t.mutation(commands.validateFamily, { ...leaseArgs, expectedRevision: staged.revision })
      if (input.scoreWrong || input.scoreMatching || input.delayed) {
        if (validated.status !== 'validated' || !('revision' in validated)) throw new Error('Expected keyed validation')
        expect(await t.mutation(commands.publishFamily, { ...leaseArgs, expectedRevision: validated.revision }))
          .toMatchObject({ status: 'published' })
        const allocation = vi.spyOn(Math, 'random').mockReturnValue(0)
        const enrolled = await owner.mutation(measurement.enrollProspect, {
          studySessionId, familyId: begun.familyId, entryPoint: 'today',
        })
        allocation.mockRestore()
        expect(enrolled).toMatchObject({ status: 'admitted' })
        if (!enrolled.assignmentId) throw new Error('Expected keyed assignment')
        const opportunity = await t.run(ctx => ctx.db.query('learnAssessmentOpportunities')
          .withIndex('by_userId_and_assignmentId_and_horizonDays', q =>
            q.eq('userId', userId).eq('assignmentId', enrolled.assignmentId!).eq('horizonDays', undefined)).unique())
        if (!opportunity) throw new Error('Missing keyed opportunity')
        const reference = { version: LEARN_V2_PUBLIC_API_VERSION, assessmentOpportunityId: opportunity._id }
        expect(await owner.mutation(api.learnV2Assessments.grantAssessmentDelivery, {
          ...reference, expectedRevision: opportunity.revision, idempotencyKey: 'factual-grant-001',
        })).toMatchObject({ status: 'granted' })
        const delivered = await owner.query(api.learnV2Assessments.getAssessment, reference)
        if (delivered.status !== 'delivered') throw new Error('Missing keyed question')
        expect(delivered.deliveredOptions).toHaveLength(4)
        // Select by the visible observation, never the private key.
        if (input.scoreMatching) expect(delivered.prompt).toContain('explicitly pair with the treatment?')
        else expect(delivered.prompt).not.toContain('assigned sources')
        const requested = input.delayed ? 'reduces water loss' : input.scoreMatching?.text ?? 'reduces nitrogen uptake'
        const selected = delivered.deliveredOptions?.find(opt => opt.text.includes(requested))
        if (!selected) throw new Error('Missing expected choice')
        const submission = await owner.mutation(api.learnV2Mastery.acceptMasterySubmission, {
          submission: {
            version: LEARN_V2_RESPONSE_CONTRACT_VERSION, idempotencyKey: 'factual-submit-001',
            response: { target: { assessmentOpportunityId: opportunity._id }, expectedRevision: 2,
              payload: { kind: 'keyed', keys: [selected.optionId] } },
          },
        })
        if (submission.kind !== 'accepted') throw new Error('Expected sealed keyed submission')
        expect(await owner.action(api.learnV2Mastery.scoreMasterySubmission, {
          version: LEARN_V2_PUBLIC_API_VERSION, submissionId: submission.submissionId, idempotencyKey: 'factual-score-001',
        })).toMatchObject({ status: 'scored', result: { scorePercent: input.delayed ? 100 : input.scoreMatching?.expected ?? 0 } })
        if (input.delayed) await verifyDelayed({ t, owner, familyId: begun.familyId, assignmentId: enrolled.assignmentId }, input.delayed)
      }
      return validated
    }
    return { baseSources, validateChoices }
  }

  test('M4 Exit P1-A regression: registered validation binds thresholds and compound multipliers', async () => {
    const { baseSources, validateChoices } = registeredValidationFixture()
    // 2. Registered family validation negative controls (MUST quarantine!)
    // (a) Operand reversal: pH > 7 -> 7 > pH
    expect(await validateChoices({
      suffix: 'ph-reversed-operand',
      matchOriginalSubstring: 'pH > 7',
      replacementAcceptedText: 'The enzyme remains active at 7 > pH inside alkaline cytosolic buffers.',
    })).toMatchObject({ status: 'quarantined' })

    // (b) Productive multipliers added to "Warming raises collision frequency..." -> tenfold, fivefold, 10-fold, 10x, 5-times
    for (const [tag, optionText] of [
      ['mult-tenfold', 'Warming raises collision frequency tenfold inside the active thermal range.'],
      ['mult-fivefold', 'Warming raises collision frequency fivefold inside the active thermal range.'],
      ['mult-10-fold', 'Warming raises collision frequency 10-fold inside the active thermal range.'],
      ['mult-10x', 'Warming raises collision frequency 10x inside the active thermal range.'],
      ['mult-5-times', 'Warming raises collision frequency 5-times inside the active thermal range.'],
    ] as const) {
      expect(await validateChoices({
        suffix: tag,
        matchOriginalSubstring: 'collision frequency',
        replacementAcceptedText: optionText,
      })).toMatchObject({ status: 'quarantined' })
    }

    // 3. Registered family validation positive controls (MUST validate cleanly without false positives!)
    // (a) Algebraically equivalent inversion: pH > 7 -> 7 < pH
    expect(await validateChoices({
      suffix: 'ph-equiv-inversion',
      matchOriginalSubstring: 'pH > 7',
      replacementAcceptedText: 'The enzyme remains active at 7 < pH inside alkaline cytosolic buffers.',
    })).toMatchObject({ status: 'validated', evidenceStatus: 'validated_inventory' })

    // (b) Faithfully grounded productive multiplier: source explicitly states "tenfold"
    const tenfoldGroundedSources = baseSources.map((src, idx) =>
      idx === 1
        ? { ...src, excerpt: 'Warming raises collision frequency tenfold inside the active thermal range.' }
        : src,
    )
    expect(await validateChoices({
      suffix: 'mult-grounded-tenfold',
      sources: tenfoldGroundedSources,
      matchOriginalSubstring: 'collision frequency',
      replacementAcceptedText: 'Warming increases collision frequency tenfold inside the active thermal range.',
    })).toMatchObject({ status: 'validated', evidenceStatus: 'validated_inventory' })
    expect(await validateChoices({
      suffix: 'mult-grounded-ten-fold-hyphen',
      sources: tenfoldGroundedSources,
      matchOriginalSubstring: 'collision frequency',
      replacementAcceptedText: 'Warming increases collision frequency ten-fold inside the active thermal range.',
    })).toMatchObject({ status: 'validated', evidenceStatus: 'validated_inventory' })
    // Mismatched multiplier against tenfold source MUST still quarantine!
    expect(await validateChoices({
      suffix: 'mult-mismatched-fivefold',
      sources: tenfoldGroundedSources,
      matchOriginalSubstring: 'collision frequency',
      replacementAcceptedText: 'Warming increases collision frequency fivefold inside the active thermal range.',
    })).toMatchObject({ status: 'quarantined' })

    // The word next to "times" or "fold" alone does not identify the magnitude.
    for (const [suffix, source, changed] of [
      ['hundreds', 'two hundred times', 'three hundred times'],
      ['compound-fold', 'twenty-five-fold', 'thirty-five-fold'],
      ['hundredfold', 'two hundredfold', 'three hundredfold'],
      ['conjunction', 'two hundred and five times', 'three hundred and five times'],
      ['fraction', 'two and a half times', 'three and a half times'],
      ['decimal', 'two point five times', 'four point five times'],
    ] as const) {
      const claim = (amount: string) => `The amplifier increases signal amplitude ${amount} under normal operating conditions.`
      const sources = baseSources.map((src, idx) => idx === 1 ? { ...src, excerpt: claim(source) } : src)
      const validate = (variant: string, amount: string) => validateChoices({
        suffix: `mult-${suffix}-${variant}`,
        sources,
        matchOriginalSubstring: 'signal amplitude',
        replacementAcceptedText: claim(amount),
      })
      expect(await validate('same', source), source).toMatchObject({ status: 'validated', evidenceStatus: 'validated_inventory' })
      expect(await validate('changed', changed), changed).toMatchObject({ status: 'quarantined' })
    }
  })

  test('M4 Exit P1-A regression: relative and repeated amounts stay with the correct quantity', async () => {
    const { baseSources, validateChoices } = registeredValidationFixture()
    // Preserve which quantity each amount modifies, including repeated amounts.
    const validateAmplifierClaim = (suffix: string, source: string, option: string) => {
      const claim = (predicate: string) => `The amplifier increases ${predicate}.`
      return validateChoices({
        suffix: `mult-binding-${suffix}`,
        sources: baseSources.map((src, idx) => idx === 1 ? { ...src, excerpt: claim(source) } : src),
        matchOriginalSubstring: 'signal amplitude',
        replacementAcceptedText: claim(option),
      })
    }
    const separate = 'signal amplitude two hundred times and noise three hundred times'
    const relative = 'the signal amplitude two hundred times relative to the noise'
    expect(await validateAmplifierClaim('ratio-full', relative, relative)).toMatchObject({ status: 'validated' })
    expect(await validateAmplifierClaim('ratio-no-articles', relative, 'signal amplitude two hundred times relative to noise'))
      .toMatchObject({ status: 'validated' })
    expect.soft(await validateAmplifierClaim('ratio-reversed', relative, 'the noise two hundred times relative to the signal amplitude'))
      .toMatchObject({ status: 'quarantined' })
    expect.soft(await validateAmplifierClaim('ratio-partial', relative, 'the noise two hundred times relative to signal amplitude'))
      .toMatchObject({ status: 'quarantined' })
    expect.soft(await validateAmplifierClaim('ratio-compared', 'the signal amplitude tenfold compared with the noise', 'the noise tenfold compared with the signal amplitude'))
      .toMatchObject({ status: 'quarantined' })
    for (const [suffix, amount] of [
      ['relative-percent', 'by 20% relative to'],
      ['relative-digits', '200 times versus'],
      ['relative-fold', 'two hundredfold compared to'],
    ] as const) {
      const original = `the signal amplitude ${amount} the noise`
      expect(await validateAmplifierClaim(`${suffix}-same`, original, original)).toMatchObject({ status: 'validated' })
      expect.soft(await validateAmplifierClaim(`${suffix}-swap`, original, `the noise ${amount} the signal amplitude`), suffix)
        .toMatchObject({ status: 'quarantined' })
    }

    const repeated = 'signal amplitude two hundred times and noise two hundred times'
    for (const [suffix, original, changed] of [
      ['amounts', separate, 'signal amplitude three hundred times and noise two hundred times'],
      ['objects', separate, 'noise two hundred times and signal amplitude three hundred times'],
      ['scope', 'signal amplitude two hundred times and leaves noise unchanged', 'noise two hundred times and leaves signal amplitude unchanged'],
      ['omitted', repeated, 'signal amplitude two hundred times and noise'],
      ['added', 'signal amplitude two hundred times and noise', repeated],
      ['mixed', 'signal amplitude tenfold and noise five times', 'signal amplitude five times and noise tenfold'],
      ['verbs', 'signal amplitude twice and triples noise', 'noise twice and triples signal amplitude'],
      ['ratio', 'signal amplitude two hundred times relative to noise', 'noise two hundred times relative to signal amplitude'],
      ['unsupported', 'signal amplitude two fifths times under normal conditions', 'signal amplitude three fifths times under normal conditions'],
    ] as const) {
      expect(await validateAmplifierClaim(`${suffix}-same`, original, original), suffix)
        .toMatchObject({ status: 'validated', evidenceStatus: 'validated_inventory' })
      expect(await validateAmplifierClaim(`${suffix}-changed`, original, changed), suffix)
        .toMatchObject({ status: 'quarantined' })
    }
  })

  function shortObservations(first: string, second: string) {
    const { baseSources, validateChoices } = registeredValidationFixture()
    const text = [
      first, second,
      'Soil bacteria convert organic residues into available nitrogen compounds.',
      'A rare mutation limits enzyme production at high temperatures.',
      'Acidic solutions neutralize excess carbonate in the test mixture.',
    ]
    return { validateChoices, sources: baseSources.map((src, index) => ({ ...src, excerpt: text[index]! })) }
  }

  test.each([
    ['pressure', 'The treatment raises the pressure.', 'The supplement increases the pressure.'],
    ['reverse', 'The treatment increases the pressure.', 'The supplement raises the pressure.'],
    ['reduction', 'The treatment reduces the pressure.', 'The supplement lowers the pressure.'],
    ['uncertain', 'The treatment raises the pressure.', 'The supplement might increase the pressure.'],
  ])('short observations with competing evidence cannot fill four places (%s)', async (suffix, first, second) => {
    const { validateChoices, sources } = shortObservations(first, second)
    expect(await validateChoices({
      suffix: 'short-' + suffix, sources, expectNoItems: true, matchOriginalSubstring: '',
    })).toMatchObject({ status: 'quarantined' })
  })

  test('short distinct observations retain all four choices and their grades', async () => {
    const { validateChoices, sources } = shortObservations('The treatment raises the pressure.', 'The supplement increases the temperature.')
    for (const [text, expected] of [['raises the pressure', 100], ['increases the temperature', 0]] as const) {
      expect(await validateChoices({
        suffix: 'short-control-' + expected, sources, matchOriginalSubstring: 'raises the pressure',
        scoreMatching: { text, expected },
      })).toMatchObject({ status: 'validated' })
    }
    expect(await validateChoices({
      suffix: 'short-injected', sources, matchOriginalSubstring: 'raises the pressure',
      replacementDistractor: 'The treatment increases the pressure.',
    })).toMatchObject({ status: 'quarantined' })
  })

  const pressure = 'The treatment raises the pressure.'
  const temperature = 'The supplement increases the temperature.'
  const treatmentEffects = 'The treatment reduces water loss and raises the temperature.'
  const supplementEffects = 'The supplement lowers salt intake and increases the pressure.'

  test.each([
    ['original', pressure + ' ' + treatmentEffects, temperature + ' ' + supplementEffects],
    ['reordered', treatmentEffects + ' ' + pressure, supplementEffects + ' ' + temperature],
    ['verbs-first', pressure + ' The treatment raises the temperature and reduces water loss.',
      temperature + ' The supplement increases the pressure and lowers salt intake.'],
    ['objects', 'The treatment raises the salinity and the pressure.', 'The supplement increases the temperature and the pressure.'],
    ['mixed', 'The treatment reduces water loss and raises salinity, density and pressure.', 'The supplement increases the pressure.'],
    ['qualified', pressure, 'The supplement lowers salt intake and might increase the pressure at night.'],
    ['unresolved', pressure, 'The supplement lowers salt intake and it increases the pressure.'],
  ])('coordinated observations cannot supply competing options (%s)', async (suffix, first, second) => {
    const { validateChoices, sources } = shortObservations(first, second)
    for (const threeForms of [true, false]) {
      expect(await validateChoices({
        suffix: 'coord-' + suffix, sources, threeForms, expectNoItems: true, matchOriginalSubstring: '',
      })).toMatchObject({ status: 'quarantined' })
    }
  })

  test.each([
    ['later', pressure + ' ' + treatmentEffects],
    ['earlier', treatmentEffects + ' ' + pressure],
    ['objects', pressure + ' The treatment raises salinity and the temperature during the afternoon.'],
    ['modal', pressure + ' The treatment reduces water loss and might raise the temperature.'],
    ['qualified-modal', pressure + ' The treatment reduces water loss and might also raise the temperature.'],
    ['unclear-verb', pressure + ' The treatment reduces water loss and nudges the temperature upward.'],
  ])('one shared effect withholds only affected coordinated observations (%s)', async (suffix, first) => {
    const { validateChoices, sources } = shortObservations(first, temperature)
    expect(await validateChoices({
      suffix: 'coord-filter-' + suffix, sources, matchOriginalSubstring: 'raises the pressure',
      inspectDistractors(choices) {
        expect(choices).toHaveLength(3)
        expect(choices).not.toContain('The treatment increases the temperature.')
      },
    })).toMatchObject({ status: 'validated', evidenceStatus: 'validated_inventory' })
  })

  // Recreate issued choices selected from the leading sentences. Sign their
  // supports against the full original excerpts, including the later evidence.
  // The registered validator gets the stored family, never a mocked verdict.
  test.each([
    ['shared', pressure + ' ' + treatmentEffects, temperature + ' ' + supplementEffects, 'quarantined'],
    ['clear', pressure + ' The treatment reduces water loss and raises salinity.',
      temperature + ' The supplement lowers salt intake and increases density.', 'validated'],
  ])('registered validation reconstructs previously issued coordinated observations (%s)', async (suffix, first, second, status) => {
    const { validateChoices, sources } = shortObservations(first, second)
    vi.spyOn(measurementItemAdapters, 'generate').mockImplementationOnce(async ({ family, sources, keyedContext }) => {
      if (!keyedContext) throw new Error('Missing original evidence')
      const excerpts = keyedContext.excerpts.map(({ source, excerpt }) => ({
        source, excerpt: { ...excerpt, excerpt: excerpt.excerpt!.split(/(?<=\.)\s/u)[0]! },
      }))
      const prior = await generateKeyedMeasurementFamily({ family, sources, keyedContext: { ...keyedContext, excerpts } })
      if (!prior) throw new Error('Missing previously issued choices')
      const members = await Promise.all(prior.members.map(async member => {
        const claims = await Promise.all(member.claims.map(async claim => {
          const supports = await Promise.all(claim.supports.map(async ({ supportDigest: _digest, ...pin }) => {
            const original = keyedContext.excerpts.find(row => row.excerpt._id === pin.sourceExcerptId)!
            const restored = { ...pin, excerptDigest: await measurementDigest(original.excerpt.excerpt) }
            return { ...restored, supportDigest: await measurementDigest(restored) }
          }))
          if (claim.part !== 'stimulus' || claim.order !== 0) return { ...claim, supports }
          const digest = await measurementDigest({
            form: member.formLabel, prompt: member.prompt, stimulus: member.declaredStimulus,
            choices: member.deliveredOptions!.map(option => option.text), pins: supports.map(pin => pin.supportDigest),
          })
          return { ...claim, supports, claim: 'Source matching exercise ' + digest }
        }))
        return { ...member, claims }
      }))
      return { ...prior, members }
    })
    expect(await validateChoices({
      suffix: 'issued-coord-' + suffix, sources, threeForms: true, matchOriginalSubstring: 'raises the pressure',
      inspectDistractors(choices) {
        expect(choices).toHaveLength(3)
        expect(choices).toContain('The treatment increases the temperature.')
      },
    })).toMatchObject({ status })
  })

  test('distinct coordinated observations keep their complete meaning through delivery and grading', async () => {
    const accepted = 'The treatment reduces water loss and raises the pressure and the temperature.'
    const other = 'The supplement lowers salt intake and increases density under dry conditions.'
    const { validateChoices, sources } = shortObservations(accepted, other)
    for (const [text, expected] of [[accepted, 100], [other.replace('supplement', 'treatment'), 0]] as const) {
      expect(await validateChoices({
        suffix: 'coord-clear-' + expected, sources, matchOriginalSubstring: 'reduces water loss',
        scoreMatching: { text, expected },
      })).toMatchObject({ status: 'validated' })
    }
  })

  test('coordinated observations preserve qualifiers, negation, relative amounts and their targets', async () => {
    const effect = 'The treatment reduces water loss and does not raise the pressure tenfold relative to the baseline at night.'
    const { validateChoices, sources } = shortObservations(effect, temperature)
    for (const [suffix, answer] of [
      ['unchanged', effect],
      ['negation', effect.replace('does not raise', 'raises')],
      ['condition', effect.replace('at night', 'at noon')],
      ['amount', effect.replace('tenfold', 'fivefold')],
      ['direction', effect.replace('pressure tenfold relative to the baseline', 'baseline tenfold relative to the pressure')],
    ] as const) {
      expect(await validateChoices({
        suffix: 'coord-scope-' + suffix, sources, matchOriginalSubstring: 'reduces water loss', replacementAcceptedText: answer,
      }), suffix).toMatchObject({ status: suffix === 'unchanged' ? 'validated' : 'quarantined' })
    }
  })

  test('M4 Exit P1-A regression: only unique source assignments can supply alternatives', async () => {
    const { baseSources, validateChoices } = registeredValidationFixture()
    const competing = 'The treatment increases root, stem, and leaf mass tenfold.'
    for (const [suffix, otherClaim] of [
      ['exact', competing],
      ['comma', 'The treatment increases root, stem and leaf mass tenfold.'],
      ['paraphrase', 'The treatment raises root, stem and leaf mass tenfold.'],
      ['uncertain', 'The treatment might increase root, stem, and leaf mass tenfold.'],
    ] as const) {
      const claims = [
        `The treatment reduces water loss during extended drought conditions. ${otherClaim}`.trim(),
        'The supplement increases root, stem, and leaf mass tenfold.',
        'Soil bacteria convert organic residues into available nitrogen compounds.',
        'A rare mutation limits enzyme production at high temperatures.',
        'Acidic solutions neutralize excess carbonate in the test mixture.',
      ]
      const fixture = {
        sources: baseSources.map((src, index) => ({ ...src, excerpt: claims[index]! })),
        matchOriginalSubstring: 'reduces water loss',
      }
      expect(await validateChoices({
        ...fixture, suffix: `generated-${suffix}`,
        inspectDistractors(choices) {
          expect(choices).toHaveLength(3)
          expect.soft(choices, suffix).not.toContain(competing)
        },
      })).toMatchObject({ status: 'validated', evidenceStatus: 'validated_inventory' })
      expect.soft(await validateChoices({
        ...fixture, suffix: `injected-${suffix}`, replacementDistractor: competing,
      }), suffix).toMatchObject({ status: 'quarantined' })
    }

    for (const change of ['prompt', 'stimulus', 'version', 'swap', 'evidence'] as const) {
      expect(await validateChoices({
        suffix: `binding-${change}`, matchOriginalSubstring: 'pH > 7', change,
      }), change).toMatchObject({ status: 'quarantined' })
    }
    expect(await validateChoices({
      suffix: 'legacy-matching', legacy: true, matchOriginalSubstring: 'pH > 7',
    })).toMatchObject({ status: 'quarantined' })
    // The duplicate fifth predicate is discarded during candidate selection but
    // still makes the underlying source assignment ambiguous.
    for (const [suffix, extra] of [
      ['shared', 'The supplement raises collision frequency inside the active thermal range.'],
      ['equivalent', 'The supplement increases collision frequency inside the active thermal range.'],
      ['unclear', 'The supplement might increase collision frequency inside the active thermal range.'],
    ] as const) {
      expect(await validateChoices({
        suffix: `hidden-${suffix}`, matchOriginalSubstring: '', expectNoItems: true,
        sources: baseSources.map((src, i) => i === 4 ? { ...src, excerpt: extra } : src),
      })).toMatchObject({ status: 'quarantined' })
    }
    for (const [suffix, subject] of [
      ['joint', 'The enzyme and the treatment'], ['unresolved', 'This unidentified substance'],
    ] as const) {
      expect(await validateChoices({
        suffix: `ambiguous-${suffix}`, matchOriginalSubstring: '', expectNoItems: true,
        sources: baseSources.slice(0, 4).map((src, i) => i === 1
          ? { ...src, excerpt: `${subject} ${suffix === 'joint' ? 'raise' : 'raises'} collision frequency inside the active thermal range.` }
          : src),
      })).toMatchObject({ status: 'quarantined' })
    }
  })

  const subjects = ['The treatment', 'The supplement', 'The catalyst', 'The buffer', 'The additive']
  const effects = ['water loss during extended drought conditions', 'oxygen transport through cell membranes',
      'enzyme activity in alkaline solutions', 'nitrogen uptake across the root surface', 'sugar storage in developing fruits']
  function factualFixture() {
    const { baseSources, validateChoices } = registeredValidationFixture()
    const factual = {
      factual: true, matchOriginalSubstring: 'reduces water loss',
      sources: baseSources.map((src, i) => ({
        ...src, excerpt: [i, ...effects.map((_, j) => j).filter(j => j !== i)]
          .map(j => `${subjects[i]} ${i === j ? 'reduces' : 'increases'} ${effects[j]}.`).join(' '),
      })),
    }
    return { factual, validateChoices }
  }

  test.each(delayedCases)('delayed Today enforces ordinary keyed family validity (%s)', async delayed => {
    policy.delivery = true
    const { factual, validateChoices } = factualFixture()
    const sources = factual.sources.map((entry, i) => i === 4
      ? { ...entry, excerpt: entry.excerpt + ' The additive reduces starch release from storage granules.' } : entry)
    expect(await validateChoices({
      ...factual, suffix: 'day7-' + delayed, delayed, sources, legacy: delayed.startsWith('legacy-'),
    })).toMatchObject({ status: 'validated' })
  })

  test('M4 Exit P1-A regression: factual questions require counterevidence through grading', async () => {
    const { factual, validateChoices } = factualFixture()
    for (const forceMatching of [false, true]) {
      expect(await validateChoices({
        suffix: forceMatching ? 'descriptor-only' : 'factual-silence',
        factual: true, forceMatching, expectNoItems: true, matchOriginalSubstring: '',
      })).toMatchObject({ status: 'quarantined' })
    }
    expect(await validateChoices({
      ...factual, suffix: 'factual-counterevidence', scoreWrong: true,
      inspectDistractors(choices) {
        expect([...choices].sort()).toEqual(effects.slice(1, 4).map(effect => `The treatment reduces ${effect}.`).sort())
      },
    })).toMatchObject({ status: 'validated', evidenceStatus: 'validated_inventory' })
    expect(await validateChoices({
      ...factual, suffix: 'legacy-factual', legacy: true, scoreWrong: true,
    })).toMatchObject({ status: 'validated', evidenceStatus: 'validated_inventory' })
    expect(await validateChoices({
      ...factual, suffix: 'rewritten-factual', change: 'stimulus',
    })).toMatchObject({ status: 'quarantined' })
    expect(await validateChoices({
      ...factual, suffix: 'opposite-polarity',
      replacementDistractor: 'The treatment increases water loss during extended drought conditions.',
    })).toMatchObject({ status: 'validated' })
    for (const [suffix, text] of [
      ['unsupported', 'The treatment reduces mineral loss through the root surface.'],
      ['uncertain', 'The treatment reduces water loss during severe winter storms.'],
      ['entailed', 'The treatment increases oxygen transport through cell membranes.'],
    ] as const) {
      expect(await validateChoices({
        ...factual, suffix: `factual-${suffix}`, replacementDistractor: text,
      })).toMatchObject({ status: 'quarantined' })
    }
  })

  test('M4 Exit P1-A regression: independent source key and scoring harness agree on quantitative variants', async () => {
    const userId = OWNER.tokenIdentifier
    const now = Date.now()
    // 4. Exhaustive unit-level matrix on verifyKeyedSourceKey & runKeyedMeasurementHarness
    const buildStandaloneFixture = async (excerptText: string, idSuffix: string) => {
      const contentHash = await measurementDigest(excerptText)
      const excerptDigest = await measurementDigest(excerptText)
      const locator = `p1a:${idSuffix}`
      const locatorDigest = await measurementDigest(locator)
      const source = {
        _id: `snap_p1a_${idSuffix}` as Id<'learnSourceSnapshots'>,
        _creationTime: now,
        userId,
        learningVoidId: 'void_p1a' as Id<'learningVoids'>,
        sourceIdentityId: `ident_p1a_${idSuffix}` as Id<'learnSourceIdentities'>,
        revision: 1,
        recordRevision: 1,
        status: 'user_accepted' as const,
        effectiveStatus: 'user_accepted' as const,
        rightsStatus: 'permitted' as const,
        conflictStatus: 'clear' as const,
        contentHash,
        sourceRevision: 'source.v1',
        createdAt: now,
      } as Doc<'learnSourceSnapshots'>
      const excerpt = {
        _id: `ex_p1a_${idSuffix}` as Id<'learnSourceExcerpts'>,
        _creationTime: now,
        userId,
        sourceSnapshotId: source._id,
        locator,
        excerpt: excerptText,
        rightsStatus: 'permitted' as const,
      } as Doc<'learnSourceExcerpts'>
      const pinBase = {
        sourceSnapshotId: source._id,
        sourceSnapshotRevision: 1,
        sourceRecordRevision: 1,
        sourceContentHash: contentHash,
        sourceRevision: 'source.v1',
        sourceExcerptId: excerpt._id,
        excerptDigest,
        locatorDigest,
        supportRevision: 1,
        rightsStatus: 'permitted' as const,
        accessStatus: 'available' as const,
        conflictStatus: 'none' as const,
        entailment: 'entailed' as const,
        verifierVersion: 'verifier.v1',
        verifierModel: 'deterministic',
      }
      const support = { ...pinBase, supportDigest: await measurementDigest(pinBase) }
      const claims = (['stimulus', 'key', 'solution'] as const).map((part, order) => ({
        order,
        part,
        claim: `${part} bound to ${idSuffix}.`,
        revision: 1,
        supports: [support],
      }))
      const evaluate = async (acceptedText: string) => {
        const member = {
          formLabel: 'A' as const,
          reserve: false,
          prompt: `In enzyme kinetics, which statement holds for ${idSuffix}?`,
          declaredStimulus: `Evaluate the ${idSuffix} condition.`,
          responseSpec: { kind: 'keyed' as const, version: 'response.v1', maxSelections: 1 },
          deliveredOptions: [
            { optionId: 'srv_opt_1', text: acceptedText },
            { optionId: 'srv_opt_2', text: excerptText.replace('remains active', 'remains inactive').replace('raises', 'lowers') },
          ],
          privateScoring: { kind: 'keyed' as const, acceptedSets: [['srv_opt_1']], normalizationVersion: 'normalize.v1' },
          referenceSolution: 'Select slot 1.',
          derivation: 'Pinned to quantitative clause.',
          scoringBinding: DETERMINISTIC_BINDING,
          claims,
        }
        const itemDigest = await measurementDigest(measurementPromptDigestPayload({
          prompt: member.prompt,
          declaredStimulus: member.declaredStimulus,
          responseSpec: member.responseSpec,
          deliveredOptions: member.deliveredOptions,
        }))
        const scoringDigest = await measurementDigest({
          payload: member.privateScoring,
          referenceSolution: member.referenceSolution,
          derivation: member.derivation,
          scoringBinding: member.scoringBinding,
        })
        const claimManifest = await Promise.all(member.claims.map(async c => ({
          ...c,
          claimDigest: await measurementDigest(c.claim),
        })))
        const sourceKeyDigest = await measurementDigest(claimManifest)
        const sourceKey = await verifyKeyedSourceKey({
          member, itemDigest, scoringDigest, sourceKeyDigest, excerpts: [excerpt], sources: [source],
        })
        const harness = await runKeyedMeasurementHarness({
          member, itemDigest, scoringDigest, sourceKeyDigest, excerpts: [excerpt], sources: [source],
        })
        return { sourceKey, harness }
      }
      return { evaluate }
    }

    const phFixture = await buildStandaloneFixture(
      'The enzyme remains active at pH > 7 inside alkaline cytosolic buffers.',
      'ph-matrix',
    )
    for (const badPh of [
      'The enzyme remains active at 7 > pH inside alkaline cytosolic buffers.',
      'The enzyme remains active at pH < 7 inside alkaline cytosolic buffers.',
      'The enzyme remains active at pH >= 7 inside alkaline cytosolic buffers.',
      'The enzyme remains active at pH ≥ 7 inside alkaline cytosolic buffers.',
      'The enzyme remains active at pH = 7 inside alkaline cytosolic buffers.',
      'The enzyme remains active at pH == 7 inside alkaline cytosolic buffers.',
      'The enzyme remains active at pH != 7 inside alkaline cytosolic buffers.',
      'The enzyme remains active at pH ≠ 7 inside alkaline cytosolic buffers.',
      'The enzyme remains active at pH > 8 inside alkaline cytosolic buffers.',
      'The enzyme remains active at pH 7 inside alkaline cytosolic buffers.',
    ]) {
      const res = await phFixture.evaluate(badPh)
      expect(res.sourceKey).toMatchObject({ decision: 'reject', coverage: 'complete' })
      expect(res.harness).toBeNull()
    }
    for (const goodPh of [
      'The enzyme remains active at pH > 7 inside alkaline cytosolic buffers.',
      'The enzyme remains active at 7 < pH inside alkaline cytosolic buffers.',
      'The enzyme remains active at 7.0 < pH inside alkaline cytosolic buffers.',
    ]) {
      const res = await phFixture.evaluate(goodPh)
      expect(res.sourceKey).toMatchObject({ decision: 'pass', coverage: 'complete' })
      expect(res.harness).not.toBeNull()
    }

    const engCompFixture = await buildStandaloneFixture(
      'The enzyme remains active when pH is greater than 7 inside alkaline cytosolic buffers.',
      'ph-english-comp',
    )
    expect((await engCompFixture.evaluate('The enzyme remains active when 7 is greater than pH inside alkaline cytosolic buffers.')).sourceKey).toMatchObject({ decision: 'reject' })
    expect((await engCompFixture.evaluate('The enzyme remains active when pH is less than 7 inside alkaline cytosolic buffers.')).sourceKey).toMatchObject({ decision: 'reject' })
    expect((await engCompFixture.evaluate('The enzyme remains active when 7 is less than pH inside alkaline cytosolic buffers.')).sourceKey).toMatchObject({ decision: 'pass' })

    const multFixture = await buildStandaloneFixture(
      'Warming raises collision frequency inside the active thermal range.',
      'mult-matrix',
    )
    for (const badMult of [
      'Warming raises collision frequency tenfold inside the active thermal range.',
      'Warming raises collision frequency fivefold inside the active thermal range.',
      'Warming raises collision frequency sixfold inside the active thermal range.',
      'Warming raises collision frequency hundredfold inside the active thermal range.',
      'Warming raises collision frequency ten-fold inside the active thermal range.',
      'Warming raises collision frequency 10-fold inside the active thermal range.',
      'Warming raises collision frequency 10x inside the active thermal range.',
      'Warming raises collision frequency 0.5x inside the active thermal range.',
      'Warming raises collision frequency 10× inside the active thermal range.',
      'Warming raises collision frequency 5-times inside the active thermal range.',
      'Warming raises collision frequency 10 times inside the active thermal range.',
      'Warming raises collision frequency ten times inside the active thermal range.',
      'Warming raises collision frequency quintuply inside the active thermal range.',
      'Warming raises collision frequency manifold inside the active thermal range.',
      'Warming raises collision frequency multifold inside the active thermal range.',
      'Warming raises collision frequency by doubling inside the active thermal range.',
      'Warming raises collision frequency by tripling inside the active thermal range.',
      'Warming raises collision frequency by halving inside the active thermal range.',
      'Warming raises collision frequency by an order of magnitude inside the active thermal range.',
      'Warming raises collision frequency by orders of magnitude inside the active thermal range.',
    ]) {
      const res = await multFixture.evaluate(badMult)
      expect(res.sourceKey).toMatchObject({ decision: 'reject', coverage: 'complete' })
      expect(res.harness).toBeNull()
    }
    expect((await multFixture.evaluate('Warming increases collision frequency inside the active thermal range.')).sourceKey).toMatchObject({ decision: 'pass', coverage: 'complete' })
  })
})
