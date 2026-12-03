import { beforeEach, describe, expect, test, vi } from 'vitest'
import {
  LEARN_TEACHING_CONTRACTS,
  LEARN_TEACHING_EXECUTION_REF_VERSION,
  LEARN_TEACHING_OWNER_DEFAULTS,
  learnTeachingContractSchema,
  learnTeachingEpochSchema,
  learnTeachingExecutionRefSchema,
  learnTeachingProtocolRefSchema,
} from './lib/learnV2TeachingEpochContract'
import { resolveLearnTeachingDispatch } from './lib/learnV2TeachingDispatch'
import { LEARN_TEACHING_FIELD_CLASSIFICATION } from './lib/learnV2TeachingFieldClassification'

const config = vi.hoisted(() => ({
  controls: undefined as { phaseDAdmission?: boolean, phaseDCanvasAdmission?: boolean } | undefined,
  lookup: vi.fn<(epochId: string, digest: string) => unknown>(),
}))

vi.mock('./lib/learnV2TeachingEpochRegistry', async (original) => {
  const registry = await original<typeof import('./lib/learnV2TeachingEpochRegistry')>()
  return {
    getFrozenLearnTeachingEpoch: (epochId: string, digest: string) =>
      config.lookup.getMockImplementation()
        ? config.lookup(epochId, digest)
        : registry.getFrozenLearnTeachingEpoch(epochId, digest),
    LEARN_TEACHING_ADMISSION_CONTROLS: {
      get phaseDAdmission() {
        return (config.controls ?? registry.LEARN_TEACHING_ADMISSION_CONTROLS).phaseDAdmission
      },
      get phaseDCanvasAdmission() {
        return (config.controls ?? registry.LEARN_TEACHING_ADMISSION_CONTROLS).phaseDCanvasAdmission
      },
    },
  }
})

const [contract] = LEARN_TEACHING_CONTRACTS
const protocol = {
  version: 'measurement.fixture.v1',
  epoch: 'measurement-fixture',
  cohortVersion: 'cohort.fixture.v1',
  baselineSha: 'b'.repeat(40),
  digest: `sha256:${'c'.repeat(64)}`,
}
const epochInput = {
  epochId: 'fixture.opaque.1',
  digest: `sha256:${'a'.repeat(64)}`,
  arm: 'treatment',
  supportedContracts: [contract],
  convexAdapterVersion: 'adapter.fixture.v1',
  policies: {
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
  },
  measurementProtocol: protocol,
}
const epoch = learnTeachingEpochSchema.parse(epochInput)
const ref = learnTeachingExecutionRefSchema.parse({
  version: LEARN_TEACHING_EXECUTION_REF_VERSION,
  kind: 'treatment',
  epochId: epoch.epochId,
  digest: epoch.digest,
})

type Input = Parameters<typeof resolveLearnTeachingDispatch>[0]
const versionedRegistration = {
  kind: 'versioned',
  adapterVersion: epoch.convexAdapterVersion,
  supportedContracts: [contract],
  contract,
} satisfies Input['registration']
const existing = {
  kind: 'existing',
  operation: 'continue',
  surface: 'other',
  ref,
} satisfies Input['target']
const root = {
  kind: 'new_root',
  operation: 'create_void',
  account: { kind: 'observed', membership: { arm: 'treatment', ref } },
} satisfies Input['target']

function dispatch(target: Input['target'], overrides: Partial<Omit<Input, 'target'>> = {}) {
  return resolveLearnTeachingDispatch({
    target,
    registration: versionedRegistration,
    pilotAllows: true,
    storedWorkAllows: true,
    ...overrides,
  })
}

beforeEach(() => {
  config.controls = undefined
  config.lookup.mockReset()
})

describe('teaching epoch contracts', () => {
  test('keep the teaching stamp and Phase C protocol reference distinct and closed', () => {
    expect(learnTeachingExecutionRefSchema.parse(ref)).toEqual(ref)
    expect(learnTeachingExecutionRefSchema.safeParse({ ...ref, kind: 'baseline' }).success).toBe(false)
    expect(learnTeachingExecutionRefSchema.safeParse({ ...ref, epoch: protocol.epoch }).success).toBe(false)
    expect(learnTeachingProtocolRefSchema.parse(protocol)).toEqual(protocol)
    expect(learnTeachingProtocolRefSchema.safeParse({ ...protocol, baselineSha: 'short' }).success).toBe(false)
    expect(learnTeachingProtocolRefSchema.safeParse({ ...protocol, digest: '' }).success).toBe(false)
  })

  test('require a closed literal and a complete set of policy pins in a treatment snapshot', () => {
    expect(learnTeachingContractSchema.parse(contract)).toBe(contract)
    expect(learnTeachingContractSchema.safeParse(undefined).success).toBe(false)
    expect(learnTeachingContractSchema.safeParse('learn-v2.teaching.v999').success).toBe(false)
    expect(learnTeachingEpochSchema.safeParse({ ...epochInput, supportedContracts: [] }).success).toBe(false)
    expect(learnTeachingEpochSchema.safeParse({ ...epochInput, policies: { scorer: 'scorer.v1' } }).success).toBe(false)
  })

  test('freeze the snapshot and default each owner slot to refusal', () => {
    expect(epoch.ownerPolicy).toEqual(LEARN_TEACHING_OWNER_DEFAULTS)
    for (const value of [epoch, epoch.policies, epoch.supportedContracts, epoch.measurementProtocol, epoch.ownerPolicy, ref]) {
      expect(Object.isFrozen(value)).toBe(true)
    }
    const nextEpoch = learnTeachingEpochSchema.parse({
      ...epochInput,
      epochId: 'fixture.opaque.2',
      digest: `sha256:${'d'.repeat(64)}`,
      policies: { ...epochInput.policies, help: 'help.v2' },
    })
    expect(nextEpoch.policies.help).toBe('help.v2')
    expect(epoch.policies.help).toBe('help.v1')
    expect(nextEpoch.measurementProtocol).toEqual(epoch.measurementProtocol)
  })

  test('classify every field slated for D1 storage', () => {
    const { users, ...work } = LEARN_TEACHING_FIELD_CLASSIFICATION
    expect(users).toEqual({ slice: 2, field: 'learnTeachingMembership', export: 'withheld' })
    const expected = [
      [3, ['learningVoids', 'learnBlueprintRevisions', 'learnLifecycleReceipts', 'learningThreads',
        'learningThreadActivities', 'learnActivityCommandReceipts'], []],
      [4, ['studyPlans', 'studyPlanRevisions', 'studySessions', 'sessionContent', 'learnPlanCommandReceipts'],
        ['learnJobs', 'learnSessionStates']],
      [5, ['masteryAttempts', 'learnAssessmentOpportunities', 'learnResponseSlots', 'learnResponses',
        'learnResponseCommandReceipts', 'learnAssessmentExposures'], ['learnPlanWorkPins', 'learnScoringExecutions', 'learnMeasurementDueWork']],
      [6, ['learnPostSealTeachingSources', 'learnPostSealPracticeBindings', 'learnPostSealHelpReceipts'], []],
    ] as const
    expect(work).toEqual(Object.fromEntries(expected.flatMap(([slice, projected, withheld]) => [
      ...projected.map(table => [table, { slice, field: 'teachingExecutionRef', export: 'opaque_epoch_id' }]),
      ...withheld.map(table => [table, { slice, field: 'teachingExecutionRef', export: 'withheld' }]),
    ])))
  })

  test('ship both controls off and no approved epoch', async () => {
    const registry = await vi.importActual<typeof import('./lib/learnV2TeachingEpochRegistry')>(
      './lib/learnV2TeachingEpochRegistry',
    )
    expect(registry.LEARN_TEACHING_ADMISSION_CONTROLS).toEqual({
      phaseDAdmission: false,
      phaseDCanvasAdmission: false,
    })
    expect(Object.isFrozen(registry.LEARN_TEACHING_ADMISSION_CONTROLS)).toBe(true)
    expect(registry.getFrozenLearnTeachingEpoch(epoch.epochId, epoch.digest)).toBeNull()

    expect(dispatch({ ...existing, ref: undefined })).toEqual({ kind: 'dev' })
    expect(dispatch({ ...root, account: { kind: 'observed' } })).toEqual({ kind: 'dev' })
    expect(dispatch({ ...root, account: { kind: 'observed', membership: { arm: 'baseline' } } })).toEqual({ kind: 'dev' })
    expect(dispatch({ ...root, account: { kind: 'unobserved' } })).toEqual({ kind: 'unavailable' })
    // A hypothetical stamp under the empty registry cannot be downgraded into baseline work.
    expect(dispatch(root)).toEqual({ kind: 'unavailable' })
    expect(dispatch(existing)).toEqual({ kind: 'unavailable' })
  })
})

describe('pure teaching dispatch', () => {
  beforeEach(() => {
    config.controls = { phaseDAdmission: true, phaseDCanvasAdmission: true }
    config.lookup.mockReturnValue(epoch)
  })

  test('leave unstamped work and observed baseline accounts to existing guards without a lookup', () => {
    const priorGuardResults = { pilotAllows: false, storedWorkAllows: false }
    expect(dispatch({ ...existing, ref: undefined }, priorGuardResults)).toEqual({ kind: 'dev' })
    expect(dispatch({ ...root, account: { kind: 'observed' } }, priorGuardResults)).toEqual({ kind: 'dev' })
    expect(dispatch({ ...root, account: { kind: 'observed', membership: { arm: 'baseline' } } })).toEqual({ kind: 'dev' })
    expect(dispatch({ ...existing, operation: 'enroll_measurement', ref: undefined })).toEqual({ kind: 'dev' })
    expect(config.lookup).not.toHaveBeenCalled()
  })

  test.each(['create_void', 'fork_void', 'upgrade_legacy_course', 'start_blueprint', 'start_canvas_thread'] as const)(
    'admit a supported treatment membership only when reserving the %s root',
    (operation) => {
      expect(dispatch({ ...root, operation })).toEqual({ kind: 'treatment', ref, epoch })
      expect(config.lookup).toHaveBeenCalledWith(ref.epochId, ref.digest)
      config.lookup.mockClear()
      expect(dispatch({ ...root, operation, account: { kind: 'unobserved' } })).toEqual({ kind: 'unavailable' })
      expect(config.lookup).not.toHaveBeenCalled()
    },
  )

  test.each([
    {},
    { phaseDAdmission: false, phaseDCanvasAdmission: true },
  ])('refuse new reservations with missing or false admission controls and continue saved work (%j)', (controls) => {
    config.controls = controls
    expect(dispatch(root)).toEqual({ kind: 'unavailable' })
    expect(dispatch({ ...existing, operation: 'reserve' })).toEqual({ kind: 'unavailable' })
    expect(dispatch(existing)).toEqual({ kind: 'treatment', ref, epoch })
  })

  test.each([undefined, false])('require separate Canvas admission for new work when Canvas control is %s', (phaseDCanvasAdmission) => {
    config.controls = { phaseDAdmission: true, phaseDCanvasAdmission }
    expect(dispatch(root)).toMatchObject({ kind: 'treatment' })
    expect(dispatch({ ...root, operation: 'start_canvas_thread' })).toEqual({ kind: 'unavailable' })
    expect(dispatch({ ...existing, surface: 'canvas', operation: 'reserve' })).toEqual({ kind: 'unavailable' })
    expect(dispatch({ ...existing, surface: 'canvas' })).toEqual({ kind: 'treatment', ref, epoch })
  })

  test.each([{ pilotAllows: false }, { storedWorkAllows: false }])('preserve a prior guard refusal (%j)', (guard) => {
    expect(dispatch(root, guard)).toEqual({ kind: 'unavailable' })
    expect(dispatch(existing, guard)).toEqual({ kind: 'unavailable' })
    expect(config.lookup).not.toHaveBeenCalled()
  })

  test('refuse incomplete membership before consulting the registry', () => {
    expect(dispatch({ ...root, account: { kind: 'observed', membership: { arm: 'treatment' } } })).toEqual({ kind: 'unavailable' })
    expect(dispatch({ ...existing, ref: { ...ref, digest: '' } })).toEqual({ kind: 'unavailable' })
    expect(config.lookup).not.toHaveBeenCalled()
  })

  test.each([
    null,
    { ...epoch, arm: 'baseline' },
    { ...epoch, epochId: 'fixture.opaque.other' },
    { ...epoch, digest: `sha256:${'e'.repeat(64)}` },
    { ...epoch, supportedContracts: [] },
    { ...epoch, policies: {} },
  ])('refuse unknown, mismatched or incomplete snapshots (%j)', (snapshot) => {
    config.lookup.mockReturnValue(snapshot)
    expect(dispatch(root)).toEqual({ kind: 'unavailable' })
    expect(dispatch(existing)).toEqual({ kind: 'unavailable' })
  })

  test('require an explicitly compatible registration and preserve the internal continuation path', () => {
    const legacy = { kind: 'legacy' } as const
    expect(dispatch(existing, { registration: legacy })).toEqual({ kind: 'unavailable' })
    expect(dispatch(root, { registration: legacy })).toEqual({ kind: 'unavailable' })
    expect(dispatch(existing, { registration: { ...versionedRegistration, supportedContracts: [] } })).toEqual({ kind: 'unavailable' })
    expect(dispatch(existing, {
      registration: { kind: 'internal', adapterVersion: epoch.convexAdapterVersion },
    })).toEqual({ kind: 'treatment', ref, epoch })
  })

  test('require explicit approval for an exact same-epoch repair adapter', () => {
    const registration = { ...versionedRegistration, adapterVersion: 'adapter.fixture.repair' }
    expect(dispatch(existing, {
      registration: { ...registration, parityApprovedRepairEpochs: [ref] },
    })).toEqual({ kind: 'unavailable' })

    const repairable = learnTeachingEpochSchema.parse({
      ...epochInput,
      epochId: 'fixture.opaque.repairable',
      digest: `sha256:${'f'.repeat(64)}`,
      ownerPolicy: { sameEpochRepair: 'allow' },
    })
    const savedRef = { ...ref, epochId: repairable.epochId, digest: repairable.digest }
    const target = { ...existing, ref: savedRef }
    config.lookup.mockReturnValue(repairable)

    expect(dispatch(target, { registration })).toEqual({ kind: 'unavailable' })
    expect(dispatch(target, {
      registration: { ...registration, parityApprovedRepairEpochs: [ref] },
    })).toEqual({ kind: 'unavailable' })
    expect(dispatch(target, {
      registration: { ...registration, parityApprovedRepairEpochs: [savedRef] },
    })).toEqual({ kind: 'treatment', ref: savedRef, epoch: repairable })
  })

  test('require a separate treatment enrollment slot and Phase C protocol reference', () => {
    const enrollment = { ...existing, operation: 'enroll_measurement' } as const
    expect(dispatch(enrollment)).toEqual({ kind: 'unavailable' })
    const allowed = { ...epoch, ownerPolicy: { treatmentMeasurementEnrollment: 'allow' } }
    config.lookup.mockReturnValue({ ...allowed, measurementProtocol: null })
    expect(dispatch(enrollment)).toEqual({ kind: 'unavailable' })
    config.lookup.mockReturnValue(allowed)
    expect(dispatch(enrollment)).toMatchObject({ kind: 'treatment', epoch: { measurementProtocol: protocol } })
    config.controls = {}
    expect(dispatch(enrollment)).toEqual({ kind: 'unavailable' })
  })

  test('require explicit fallback approval and confine it to fresh roots with verified support', () => {
    config.controls = {}
    expect(dispatch(root)).toEqual({ kind: 'unavailable' })
    config.lookup.mockReturnValue({ ...epoch, ownerPolicy: { treatmentBaselineFallback: 'allow' } })
    expect(dispatch(root)).toEqual({ kind: 'dev' })
    expect(dispatch(root, { pilotAllows: false })).toEqual({ kind: 'unavailable' })
    expect(dispatch(root, { registration: { kind: 'legacy' } })).toEqual({ kind: 'unavailable' })
    expect(dispatch({ ...existing, operation: 'reserve' })).toEqual({ kind: 'unavailable' })
    expect(dispatch(existing)).toMatchObject({ kind: 'treatment', ref })
  })
})
