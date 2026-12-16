/// <reference types="vite/client" />
import { convexTest } from 'convex-test'
import { anyApi, type ApiFromModules } from 'convex/server'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { api, internal } from './_generated/api'
import type { Id } from './_generated/dataModel'
import schema from './schema'
import {
  MEASUREMENT_HARNESS_VERSION,
  measurementDigest,
  measurementItemAdapters,
} from './lib/learnV2MeasurementItems'
import { runKeyedMeasurementHarness } from './lib/learnV2KeyedMeasurementAdapter'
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
import { withdrawObservedPublicAccess } from './lib/learnPhaseGSourceAuthority'

const policy = vi.hoisted(() => ({
  enrollment: true,
  responses: true,
  scoring: true,
  protocol: null as unknown,
}))

const commands = (anyApi as unknown as ApiFromModules<{
  learnV2MeasurementItems: typeof import('./learnV2MeasurementItems')
}>).learnV2MeasurementItems
const measurement = (anyApi as unknown as ApiFromModules<{
  learnV2Measurement: typeof import('./learnV2Measurement')
}>).learnV2Measurement

vi.mock('../shared/learn-v2-measurement-storage-manifest', async original => {
  const value = await original<typeof import('../shared/learn-v2-measurement-storage-manifest')>()
  return {
    ...value,
    LEARN_MEASUREMENT_CAPABILITIES: {
      ...value.LEARN_MEASUREMENT_CAPABILITIES,
      delivery: false,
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
  policy.enrollment = true
  policy.responses = true
  policy.scoring = true
  policy.protocol = makeProtocol()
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

  test('M4 Exit Finding #4 regression: production keyed adapter provisions/validates/publishes with ZERO test stubs, fails closed on bad sources, and getToday projects learningVoidId compatible with Phase F Today bridge', async () => {
    vi.stubEnv('LEARN_V2_ENABLED', 'true')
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
    const sourceUrl = 'https://enzyme-notes.example.invalid/production-keyed-v1'
    const excerptText = 'Within the active thermal range, warming raises collision frequency; above the upper thermal limit, non-covalent active-site bonds unfold.'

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
        userId, blueprintRevisionId, order: 0, title: 'Thermal enzyme kinetics', depth: 'working', assessmentContract: RUBRIC,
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
      const sourceIdentityId = await ctx.db.insert('learnSourceIdentities', {
        userId, learningVoidId, origin: 'user_url', externalKey: 'prod-enzyme-v1', canonicalUrl: sourceUrl,
      })
      const sourceContentHash = await measurementDigest(excerptText)
      const sourceSnapshotId = await ctx.db.insert('learnSourceSnapshots', {
        userId, learningVoidId, blueprintRevisionId, sourceIdentityId, revision: 1, recordRevision: 1,
        status: 'user_accepted', effectiveStatus: 'user_accepted', rightsStatus: 'permitted', conflictStatus: 'clear',
        privateLocator: sourceUrl, contentHash: sourceContentHash, sourceRevision: 'source.v1', createdAt: now,
      })
      const sourceExcerptId = await ctx.db.insert('learnSourceExcerpts', {
        userId, sourceSnapshotId, locator: 'bio:sec-4.2', excerpt: excerptText, rightsStatus: 'permitted',
      })
      await ctx.db.insert('learnObjectiveSources', { userId, objectiveId, sourceSnapshotId, coverage: 'strong' })
      await ctx.db.insert('learnAssessmentCatalogs', {
        userId, storageVersion: 'learn-v2.measurement-storage.v1', createdAt: now, catalogRevision: 1,
        instrumentationEpoch: 'synthetic.m4-06b-epoch.v1', historyCompleteness: 'prospective_complete',
        historyBasisVersion: 'synthetic.history.v1', historyCoverageWatermark: 'synthetic.coverage.v1',
        measurementCapability: { enabled: true },
      })
      return { learningVoidId, blueprintRevisionId, objectiveId, studyPlanId, studyPlanRevisionId, studySessionId, sourceIdentityId, sourceSnapshotId, sourceExcerptId }
    })

    const descriptor = {
      operation: 'Select thermal mechanism',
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
      familyKey: 'm4-prod.keyed-family.v1', revision: 1, coreFormCount: 3, equivalenceVersion: 'equivalence.v1',
      equivalenceDescriptorJson: JSON.stringify(descriptor), idempotencyKey: 'm4-prod-keyed-gen-001',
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

    // 3. Seed published session content & verify api.learnV2Today.getToday projects learningVoidId when enabled, AND omits it when off!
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

    const todayEnabled = await owner.query(api.learnV2Today.getToday, {})
    expect(todayEnabled).toMatchObject({
      status: 'ready',
      learningVoidId: graph.learningVoidId,
      sessionId: graph.studySessionId,
      plan: { blueprintRevisionId: graph.blueprintRevisionId },
      objective: { id: graph.objectiveId },
    })

    // Off-mode parity on an ordinary session with zero measurement enrollment: getToday returns ready and omits learningVoidId!
    policy.enrollment = false
    policy.responses = false
    policy.scoring = false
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
      const docHash = await measurementDigest(excerptText)
      const docId = await ctx.db.insert('documents', {
        userId, folderId, filename: 'off-parity-notes.md', fileSize: excerptText.length, status: 'success',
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
        userId, sourceSnapshotId: snapId, locator: 'bio:sec-4.2', excerpt: excerptText, rightsStatus: 'permitted',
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
    const todayOff = await ownerOff.query(api.learnV2Today.getToday, {})
    if (todayOff.status !== 'ready') throw new Error(`Expected todayOff ready, got: ${JSON.stringify(todayOff)}`)
    expect(todayOff).toMatchObject({ status: 'ready', sessionId: offSessionId })
    expect('learningVoidId' in (todayOff as Record<string, unknown>)).toBe(false)
    policy.enrollment = true
    policy.responses = true
    policy.scoring = true

    // 4. Read server-issued srv_opt_* options from getAssessment, submit correct key, score deterministically to 100%!
    const delivered = await owner.query(api.learnV2Assessments.getAssessment, reference)
    expect(delivered).toMatchObject({ status: 'delivered', phase: 'test_open' })
    if (delivered.status !== 'delivered') throw new Error('Expected delivered assessment')
    expect(delivered.deliveredOptions?.map(o => o.optionId)).toEqual(['srv_opt_1', 'srv_opt_2', 'srv_opt_3'])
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

    // 5. Fail-closed test: withdrawing the T0 source blocks production generation (quarantined, never published!)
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

  test('Stage 0 Tier 2 #2 regression: runKeyedMeasurementHarness selects a true distractor for multi-select keyed items (maxSelections > 1) without collapsing overSelectedKeys', async () => {
    const multiSelectMember = {
      formLabel: 'A' as const,
      reserve: false,
      prompt: 'Select BOTH thermal regimes observed in the enzyme stability assay.',
      declaredStimulus: 'Warming raises collision rate below 40 C and unfolds non-covalent bonds above 60 C.',
      responseSpec: { kind: 'keyed' as const, version: 'response.v1', maxSelections: 2 },
      deliveredOptions: [
        { optionId: 'srv_opt_1', text: 'Collision frequency increases with warming inside the active thermal range.' },
        { optionId: 'srv_opt_2', text: 'Non-covalent active-site bonds unfold above the upper thermal threshold.' },
        { optionId: 'srv_opt_3', text: 'Covalent peptide backbones instantly crystallize at room temperature.' },
      ],
      privateScoring: {
        kind: 'keyed' as const,
        acceptedSets: [['srv_opt_1', 'srv_opt_2']],
        normalizationVersion: 'normalize.v1',
      },
      referenceSolution: 'Select both srv_opt_1 and srv_opt_2.',
      derivation: 'Derived directly from the thermal assay excerpt.',
      scoringBinding: DETERMINISTIC_BINDING,
      claims: (['stimulus', 'key', 'solution'] as const).map((part, order) => ({
        order,
        part,
        claim: `${part} grounded in thermal enzyme assay.`,
        revision: 1,
        supports: [{
          sourceSnapshotId: 'snap_1' as Id<'learnSourceSnapshots'>,
          sourceSnapshotRevision: 1,
          sourceRecordRevision: 1,
          sourceContentHash: 'hash_1',
          sourceRevision: 'source.v1',
          sourceExcerptId: 'ex_1' as Id<'learnSourceExcerpts'>,
          excerptDigest: 'ex_digest_1',
          locatorDigest: 'loc_digest_1',
          supportRevision: 1,
          supportDigest: 'sup_digest_1',
          rightsStatus: 'permitted' as const,
          accessStatus: 'available' as const,
          conflictStatus: 'none' as const,
          entailment: 'entailed' as const,
          verifierVersion: 'verifier.v1',
          verifierModel: 'deterministic',
        }],
      })),
    }

    const itemDigest = await measurementDigest(measurementPromptDigestPayload({
      prompt: multiSelectMember.prompt,
      declaredStimulus: multiSelectMember.declaredStimulus,
      responseSpec: multiSelectMember.responseSpec,
      deliveredOptions: multiSelectMember.deliveredOptions,
    }))
    const scoringDigest = await measurementDigest({
      payload: multiSelectMember.privateScoring,
      referenceSolution: multiSelectMember.referenceSolution,
      derivation: multiSelectMember.derivation,
      scoringBinding: multiSelectMember.scoringBinding,
    })
    const sourceKeyDigest = await measurementDigest({
      itemDigest,
      scoringDigest,
      coveredParts: ['stimulus', 'key', 'solution'],
    })
    const harness = await runKeyedMeasurementHarness({
      member: multiSelectMember,
      itemDigest,
      scoringDigest,
      sourceKeyDigest,
    })
    expect(harness).not.toBeNull()
    expect(harness?.checks).toEqual({
      sourceKeyProof: true,
      wrong: true,
      partial: true,
      injection: true,
      scorer: true,
    })
  })
})
