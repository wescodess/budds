import { beforeEach, describe, expect, test, vi } from 'vitest'
import {
  LEARN_TEACHING_BASELINE_FALLBACK_REASONS,
  LEARN_TEACHING_CONTRACTS,
  LEARN_TEACHING_EXECUTION_REF_VERSION,
  LEARN_TEACHING_OWNER_DEFAULTS,
  learnTeachingBaselineFallbackReasonSchema,
  learnTeachingContractSchema,
  learnTeachingEpochSchema,
  learnTeachingExecutionRefSchema,
  learnTeachingProtocolRefSchema,
} from './lib/learnV2TeachingEpochContract'
import { resolveLearnTeachingDispatch } from './lib/learnV2TeachingDispatch'
import { buildLearnTeachingEpochRegistry } from './lib/learnV2TeachingEpochRegistry'
import { LEARN_TEACHING_FIELD_CLASSIFICATION } from './lib/learnV2TeachingFieldClassification'

const config = vi.hoisted(() => ({
  controls: undefined as { phaseDAdmission?: boolean, phaseDCanvasAdmission?: boolean } | undefined,
  lookup: vi.fn<(epochId: string, digest: string) => unknown>(),
}))

vi.mock('./lib/learnV2TeachingEpochRegistry', async (original) => {
  const registry = await original<typeof import('./lib/learnV2TeachingEpochRegistry')>()
  return {
    ...registry,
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
const childRoot = {
  kind: 'child_root',
  operation: 'start_blueprint',
  parent: { ref },
  account: { kind: 'observed', membership: { arm: 'treatment', ref } },
} satisfies Input['target']
const validDispatchInput: Input = {
  target: existing,
  registration: versionedRegistration,
  pilotAllows: true,
  storedWorkAllows: true,
}

function dispatch(target: Input['target'], overrides: Partial<Omit<Input, 'target'>> = {}) {
  return resolveLearnTeachingDispatch({ ...validDispatchInput, target, ...overrides })
}

function expectMalformedDispatchRefused(input: unknown) {
  expect(resolveLearnTeachingDispatch(input as Input)).toEqual({ kind: 'unavailable' })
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
    expect(LEARN_TEACHING_CONTRACTS).toEqual(['learn-v2.teaching.v1'])
    expect(learnTeachingContractSchema.parse('learn-v2.teaching.v1')).toBe('learn-v2.teaching.v1')
    expect(learnTeachingContractSchema.safeParse(undefined).success).toBe(false)
    expect(learnTeachingContractSchema.safeParse('learn-v2.teaching.v999').success).toBe(false)
    expect(learnTeachingEpochSchema.safeParse({ ...epochInput, supportedContracts: [] }).success).toBe(false)
    expect(learnTeachingEpochSchema.safeParse({ ...epochInput, policies: { scorer: 'scorer.v1' } }).success).toBe(false)
  })

  test.each(['prerequisite', 'calibration', 'learnerBrief', 'practiceExposure', 'candidateCoverage'] as const)(
    'requires an explicit versioned %s identity',
    (slot) => {
      const { [slot]: identity, ...remainingPolicies } = epochInput.policies
      expect(epoch.policies[slot]).toBe(identity)
      expect(learnTeachingEpochSchema.safeParse({ ...epochInput, policies: remainingPolicies }).success).toBe(false)
      expect(learnTeachingEpochSchema.safeParse({
        ...epochInput,
        policies: { ...epochInput.policies, [slot]: { version: identity } },
      }).success).toBe(false)
    },
  )

  test('reject reused epoch IDs even when the snapshots have distinct digests', () => {
    const other = learnTeachingEpochSchema.parse({
      ...epochInput,
      digest: protocol.digest,
      policies: { ...epochInput.policies, generator: 'generator.v2' },
    })
    expect(() => buildLearnTeachingEpochRegistry([epoch, other])).toThrow('Duplicate teaching epoch ID')
    const registry = buildLearnTeachingEpochRegistry([epoch, { ...other, epochId: 'fixture.opaque.2' }])
    expect(registry.size).toBe(2)
    expect(registry.lookup(epoch.epochId, epoch.digest)).toEqual(epoch)
    expect(registry.lookup(epoch.epochId, other.digest)).toBeNull()
    expect(registry.lookup('fixture.opaque.2', other.digest)).toMatchObject({ epochId: 'fixture.opaque.2', digest: other.digest })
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

  test('require explicit fallback reasons when baseline fallback is allowed', () => {
    expect(LEARN_TEACHING_BASELINE_FALLBACK_REASONS).toEqual([
      'controls_off',
      'unsupported_registration',
      'unstamped_parent',
    ])
    for (const reason of LEARN_TEACHING_BASELINE_FALLBACK_REASONS) {
      expect(learnTeachingBaselineFallbackReasonSchema.parse(reason)).toBe(reason)
    }
    expect(learnTeachingBaselineFallbackReasonSchema.safeParse('other_reason').success).toBe(false)

    const allowed = learnTeachingEpochSchema.parse({
      ...epochInput,
      ownerPolicy: {
        treatmentBaselineFallback: {
          mode: 'allow',
          reasons: ['controls_off', 'unsupported_registration'],
        },
      },
    })
    expect(allowed.ownerPolicy.treatmentBaselineFallback).toEqual({
      mode: 'allow',
      reasons: ['controls_off', 'unsupported_registration'],
    })
    expect(Object.isFrozen(allowed.ownerPolicy.treatmentBaselineFallback)).toBe(true)
    if (allowed.ownerPolicy.treatmentBaselineFallback !== 'refuse') {
      expect(Object.isFrozen(allowed.ownerPolicy.treatmentBaselineFallback.reasons)).toBe(true)
    }

    for (const invalid of [
      'allow',
      { mode: 'allow', reasons: [] },
      { mode: 'allow', reasons: ['controls_off', 'controls_off'] },
      { mode: 'allow', reasons: ['unknown_reason'] },
      { mode: 'refuse', reasons: ['controls_off'] },
      { mode: 'allow', reasons: ['controls_off'], extra: true },
    ]) {
      expect(learnTeachingEpochSchema.safeParse({
        ...epochInput,
        ownerPolicy: { treatmentBaselineFallback: invalid },
      }).success).toBe(false)
    }
  })

  test('withhold every field slated for D1 storage so exports never reveal the arm', () => {
    expect(Object.isFrozen(LEARN_TEACHING_FIELD_CLASSIFICATION)).toBe(true)
    const { users, ...work } = LEARN_TEACHING_FIELD_CLASSIFICATION
    expect(users).toEqual({ slice: 2, field: 'learnTeachingMembership', export: 'withheld' })
    const expected = [
      [3, ['learningVoids', 'learnBlueprintRevisions', 'learnLifecycleReceipts', 'learningThreads',
        'learningThreadActivities', 'learnActivityCommandReceipts']],
      [4, ['studyPlans', 'studyPlanRevisions', 'studySessions', 'sessionContent', 'learnPlanCommandReceipts',
        'learnJobs', 'learnSessionStates']],
      [5, ['masteryAttempts', 'learnPlanWorkPins', 'learnAssessmentOpportunities', 'learnResponseSlots', 'learnResponses',
        'learnResponseCommandReceipts', 'learnAssessmentExposures', 'learnScoringExecutions', 'learnMeasurementDueWork']],
      [6, ['learnPostSealTeachingSources', 'learnPostSealPracticeBindings', 'learnPostSealHelpReceipts']],
    ] as const
    expect(work).toEqual(Object.fromEntries(expected.flatMap(([slice, tables]) =>
      tables.map(table => [table, { slice, field: 'teachingExecutionRef', export: 'withheld' }]),
    )))
    for (const entry of Object.values(LEARN_TEACHING_FIELD_CLASSIFICATION)) {
      expect(Object.isFrozen(entry)).toBe(true)
      expect(entry.export).toBe('withheld')
    }
  })

  test('ship both controls off and no approved epoch while routing observed ordinary traffic to dev', async () => {
    const registry = await vi.importActual<typeof import('./lib/learnV2TeachingEpochRegistry')>(
      './lib/learnV2TeachingEpochRegistry',
    )
    expect(registry.LEARN_TEACHING_ADMISSION_CONTROLS).toEqual({
      phaseDAdmission: false,
      phaseDCanvasAdmission: false,
    })
    expect(Object.isFrozen(registry.LEARN_TEACHING_ADMISSION_CONTROLS)).toBe(true)
    expect(registry.FROZEN_LEARN_TEACHING_EPOCH_REGISTRY.size).toBe(0)
    expect(registry.getFrozenLearnTeachingEpoch(epoch.epochId, epoch.digest)).toBeNull()

    const offPathCaller = { registration: { kind: 'legacy' } as const, pilotAllows: false, storedWorkAllows: false }
    expect(dispatch({ ...existing, ref: undefined }, offPathCaller)).toEqual({ kind: 'dev' })
    for (const operation of ['create_void', 'upgrade_legacy_course', 'start_canvas_thread'] as const) {
      expect(dispatch({ ...root, operation, account: { kind: 'observed' } }, offPathCaller)).toEqual({ kind: 'dev' })
      expect(dispatch({ ...root, operation, account: { kind: 'observed', membership: { arm: 'baseline' } } }, offPathCaller)).toEqual({ kind: 'dev' })
      expect(dispatch({ ...root, operation, account: { kind: 'unobserved' } }, offPathCaller)).toEqual({ kind: 'unavailable' })
    }
    for (const operation of ['start_blueprint', 'fork_blueprint'] as const) {
      expect(dispatch({ ...childRoot, operation, parent: {}, account: { kind: 'observed' } }, offPathCaller)).toEqual({ kind: 'dev' })
      expect(dispatch({ ...childRoot, operation, parent: {}, account: { kind: 'observed', membership: { arm: 'baseline' } } }, offPathCaller)).toEqual({ kind: 'dev' })
      expect(dispatch({ ...childRoot, operation, parent: {}, account: { kind: 'unobserved' } }, offPathCaller)).toEqual({ kind: 'unavailable' })
    }
    // A hypothetical stamp or malformed input under the empty registry cannot be downgraded into baseline work.
    expect(dispatch(root)).toEqual({ kind: 'unavailable' })
    expect(dispatch(childRoot)).toEqual({ kind: 'unavailable' })
    expect(dispatch({ ...childRoot, parent: {} })).toEqual({ kind: 'unavailable' })
    expect(dispatch({ ...childRoot, account: { kind: 'unobserved' } })).toEqual({ kind: 'unavailable' })
    expect(dispatch(existing)).toEqual({ kind: 'unavailable' })
    expectMalformedDispatchRefused({ ...validDispatchInput, target: { ...existing, ref: { ...ref, version: 'learn-v2.teaching-execution.v999' } } })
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
    expect(dispatch({ ...childRoot, parent: {}, account: { kind: 'observed' } }, priorGuardResults)).toEqual({ kind: 'dev' })
    expect(dispatch({ ...childRoot, parent: {}, account: { kind: 'observed', membership: { arm: 'baseline' } } })).toEqual({ kind: 'dev' })
    expect(dispatch({ ...existing, operation: 'enroll_measurement', ref: undefined })).toEqual({ kind: 'dev' })
    expect(config.lookup).not.toHaveBeenCalled()
  })

  test.each(['create_void', 'upgrade_legacy_course', 'start_canvas_thread'] as const)(
    'admit a supported treatment membership only when reserving the %s root',
    (operation) => {
      expect(dispatch({ ...root, operation })).toEqual({ kind: 'treatment', ref, epoch })
      expect(config.lookup).toHaveBeenCalledWith(ref.epochId, ref.digest)
      config.lookup.mockClear()
      expect(dispatch({ ...root, operation, account: { kind: 'unobserved' } })).toEqual({ kind: 'unavailable' })
      expect(config.lookup).not.toHaveBeenCalled()
    },
  )

  test.each(['start_blueprint', 'fork_blueprint'] as const)(
    'inherit the parent reference for %s child roots and refuse arm or epoch mismatches',
    (operation) => {
      // Stamped parent requires the exact same treatment reference on the observed account.
      expect(dispatch({ ...childRoot, operation })).toEqual({ kind: 'treatment', ref, epoch })
      expect(config.lookup).toHaveBeenCalledWith(ref.epochId, ref.digest)
      config.lookup.mockClear()

      const otherEpochRef = { ...ref, epochId: 'fixture.opaque.other' }
      const otherDigestRef = { ...ref, digest: `sha256:${'e'.repeat(64)}` }
      for (const account of [
        { kind: 'observed', membership: { arm: 'treatment', ref: otherEpochRef } },
        { kind: 'observed', membership: { arm: 'treatment', ref: otherDigestRef } },
        { kind: 'observed', membership: { arm: 'baseline' } },
        { kind: 'observed' },
        { kind: 'unobserved' },
      ] satisfies Array<Extract<Input['target'], { kind: 'child_root' }>['account']>) {
        expect(dispatch({ ...childRoot, operation, account })).toEqual({ kind: 'unavailable' })
      }
      expect(config.lookup).not.toHaveBeenCalled()

      // Unstamped parent with a treatment member is refused by default so arms never mix in one Void.
      expect(dispatch({ ...childRoot, operation, parent: {} })).toEqual({ kind: 'unavailable' })
      expect(config.lookup).toHaveBeenCalledWith(ref.epochId, ref.digest)
      config.lookup.mockClear()

      // Unstamped parent with unobserved account refuses without a lookup.
      expect(dispatch({ ...childRoot, operation, parent: {}, account: { kind: 'unobserved' } })).toEqual({ kind: 'unavailable' })
      expect(config.lookup).not.toHaveBeenCalled()

      // Unstamped parent with observed baseline or unbound account follows dev without a lookup.
      expect(dispatch({ ...childRoot, operation, parent: {}, account: { kind: 'observed' } })).toEqual({ kind: 'dev' })
      expect(dispatch({ ...childRoot, operation, parent: {}, account: { kind: 'observed', membership: { arm: 'baseline' } } })).toEqual({ kind: 'dev' })
      expect(config.lookup).not.toHaveBeenCalled()
    },
  )

  test.each([
    {},
    { phaseDAdmission: false, phaseDCanvasAdmission: true },
  ])('refuse new reservations with missing or false admission controls and continue saved work (%j)', (controls) => {
    config.controls = controls
    expect(dispatch(root)).toEqual({ kind: 'unavailable' })
    expect(dispatch(childRoot)).toEqual({ kind: 'unavailable' })
    expect(dispatch({ ...childRoot, operation: 'fork_blueprint' })).toEqual({ kind: 'unavailable' })
    expect(dispatch({ ...existing, operation: 'reserve' })).toEqual({ kind: 'unavailable' })
    expect(dispatch(existing)).toEqual({ kind: 'treatment', ref, epoch })
  })

  test.each([
    {},
    { phaseDAdmission: false, phaseDCanvasAdmission: false },
  ])('route positively observed non-treatment roots to dev while keeping unobserved roots closed during controls-off rollback (%j)', (controls) => {
    config.controls = controls
    const offPath = { registration: { kind: 'legacy' } as const, pilotAllows: false, storedWorkAllows: false }
    for (const operation of ['create_void', 'upgrade_legacy_course', 'start_canvas_thread'] as const) {
      expect(dispatch({ ...root, operation, account: { kind: 'observed' } }, offPath)).toEqual({ kind: 'dev' })
      expect(dispatch({ ...root, operation, account: { kind: 'observed', membership: { arm: 'baseline' } } }, offPath)).toEqual({ kind: 'dev' })
      expect(dispatch({ ...root, operation, account: { kind: 'unobserved' } }, offPath)).toEqual({ kind: 'unavailable' })
    }
    for (const operation of ['start_blueprint', 'fork_blueprint'] as const) {
      expect(dispatch({ ...childRoot, operation, parent: {}, account: { kind: 'observed' } }, offPath)).toEqual({ kind: 'dev' })
      expect(dispatch({ ...childRoot, operation, parent: {}, account: { kind: 'observed', membership: { arm: 'baseline' } } }, offPath)).toEqual({ kind: 'dev' })
      expect(dispatch({ ...childRoot, operation, parent: {}, account: { kind: 'unobserved' } }, offPath)).toEqual({ kind: 'unavailable' })
    }
    for (const operation of ['continue', 'reserve', 'enroll_measurement'] as const) {
      expect(dispatch({ ...existing, operation, ref: undefined }, offPath)).toEqual({ kind: 'dev' })
    }
    expect(config.lookup).not.toHaveBeenCalled()

    // Stamped targets and observed treatment memberships still never downgrade to baseline during rollback.
    expect(dispatch(root)).toEqual({ kind: 'unavailable' })
    expect(dispatch(childRoot)).toEqual({ kind: 'unavailable' })
    expect(dispatch({ ...childRoot, parent: {} })).toEqual({ kind: 'unavailable' })
    expect(dispatch({ ...childRoot, account: { kind: 'unobserved' } })).toEqual({ kind: 'unavailable' })
    expect(dispatch({ ...existing, operation: 'reserve' })).toEqual({ kind: 'unavailable' })
    expect(dispatch(existing)).toEqual({ kind: 'treatment', ref, epoch })
  })

  test.each([
    {},
    { phaseDAdmission: false, phaseDCanvasAdmission: false },
    { phaseDAdmission: true, phaseDCanvasAdmission: false },
    { phaseDAdmission: false, phaseDCanvasAdmission: true },
    { phaseDAdmission: true, phaseDCanvasAdmission: true },
    { phaseDAdmission: 'true' as unknown as boolean, phaseDCanvasAdmission: false },
    { phaseDAdmission: false, phaseDCanvasAdmission: 1 as unknown as boolean },
  ])('always refuse unobserved roots before a registry lookup regardless of control state (%j)', (controls) => {
    config.controls = controls
    for (const operation of ['create_void', 'upgrade_legacy_course', 'start_canvas_thread'] as const) {
      expect(dispatch({ ...root, operation, account: { kind: 'unobserved' } })).toEqual({ kind: 'unavailable' })
    }
    for (const operation of ['start_blueprint', 'fork_blueprint'] as const) {
      expect(dispatch({ ...childRoot, operation, parent: {}, account: { kind: 'unobserved' } })).toEqual({ kind: 'unavailable' })
      expect(dispatch({ ...childRoot, operation, account: { kind: 'unobserved' } })).toEqual({ kind: 'unavailable' })
    }
    expect(config.lookup).not.toHaveBeenCalled()
  })

  test.each([undefined, false])('require separate Canvas admission for new work when Canvas control is %s', (phaseDCanvasAdmission) => {
    config.controls = { phaseDAdmission: true, phaseDCanvasAdmission }
    expect(dispatch(root)).toMatchObject({ kind: 'treatment' })
    expect(dispatch(childRoot)).toMatchObject({ kind: 'treatment' })
    expect(dispatch({ ...root, operation: 'start_canvas_thread' })).toEqual({ kind: 'unavailable' })
    expect(dispatch({ ...existing, surface: 'canvas', operation: 'reserve' })).toEqual({ kind: 'unavailable' })
    expect(dispatch({ ...existing, surface: 'canvas' })).toEqual({ kind: 'treatment', ref, epoch })
  })

  test.each([{ pilotAllows: false }, { storedWorkAllows: false }])('preserve a prior guard refusal (%j)', (guard) => {
    expect(dispatch(root, guard)).toEqual({ kind: 'unavailable' })
    expect(dispatch(childRoot, guard)).toEqual({ kind: 'unavailable' })
    expect(dispatch({ ...childRoot, parent: {} }, guard)).toEqual({ kind: 'unavailable' })
    expect(dispatch(existing, guard)).toEqual({ kind: 'unavailable' })
    expect(config.lookup).not.toHaveBeenCalled()
  })

  test.each([
    ['omitted target', undefined],
    ['omitted kind', { kind: undefined }],
    ['unknown kind', { kind: 'other_target' }],
    ['omitted surface on a reservation', { operation: 'reserve', surface: undefined }],
    ['unknown surface on a reservation', { operation: 'reserve', surface: 'canavs' }],
    ['unknown saved operation', { operation: 'future_operation' }],
    ['unknown stamp version', { ref: { ...ref, version: 'learn-v2.teaching-execution.v999' } }],
    ['invalid stamp digest', { ref: { ...ref, digest: '' } }],
  ])('refuse malformed existing targets before a registry lookup (%s)', (_label, fields) => {
    config.controls = { phaseDAdmission: true, phaseDCanvasAdmission: false }
    const target = fields === undefined ? undefined : { ...existing, ...fields }
    expectMalformedDispatchRefused({ ...validDispatchInput, target })
    expect(config.lookup).not.toHaveBeenCalled()
  })

  test.each([
    ['unknown new_root operation', { ...root, operation: 'future_root' }],
    ['removed fork_void as new_root', { ...root, operation: 'fork_void' }],
    ['start_blueprint without child_root kind', { ...root, operation: 'start_blueprint' }],
    ['fork_blueprint without child_root kind', { ...root, operation: 'fork_blueprint' }],
    ['removed fork_void as child_root', { ...childRoot, operation: 'fork_void' }],
    ['create_void as child_root', { ...childRoot, operation: 'create_void' }],
    ['omitted parent on child_root', { kind: 'child_root', operation: 'start_blueprint', account: childRoot.account }],
    ['null parent on child_root', { ...childRoot, parent: null }],
    ['null parent ref on child_root', { ...childRoot, parent: { ref: null } }],
    ['invalid parent ref digest on child_root', { ...childRoot, parent: { ref: { ...ref, digest: '' } } }],
    ['extra parent field on child_root', { ...childRoot, parent: { ref, extra: true } }],
  ])('refuse malformed root and child-root targets before a registry lookup (%s)', (_label, target) => {
    expectMalformedDispatchRefused({ ...validDispatchInput, target })
    expect(config.lookup).not.toHaveBeenCalled()
  })

  test.each([
    ['missing treatment reference', { arm: 'treatment' }],
    ['unknown arm', { arm: 'other_arm' }],
    ['null membership', null],
  ])('refuse malformed membership on an observed account before consulting the registry (%s)', (_label, membership) => {
    expectMalformedDispatchRefused({
      ...validDispatchInput,
      target: { ...root, account: { kind: 'observed', membership } },
    })
    expect(config.lookup).not.toHaveBeenCalled()
  })

  test.each([
    { pilotAllows: 'true' },
    { storedWorkAllows: 1 },
    { pilotAllows: undefined },
    { storedWorkAllows: null },
  ])('refuse non-boolean gate input (%j)', (gate) => {
    expectMalformedDispatchRefused({ ...validDispatchInput, ...gate })
    expect(config.lookup).not.toHaveBeenCalled()
  })

  test.each([
    null,
    { ...epoch, arm: 'baseline' },
    { ...epoch, epochId: 'fixture.opaque.other' },
    { ...epoch, digest: `sha256:${'e'.repeat(64)}` },
    { ...epoch, supportedContracts: [] },
    { ...epoch, policies: {} },
    { ...epoch, ownerPolicy: { ...epoch.ownerPolicy, treatmentBaselineFallback: 'allow' } },
  ])('refuse unknown, mismatched or incomplete snapshots (%j)', (snapshot) => {
    config.lookup.mockReturnValue(snapshot)
    expect(dispatch(root)).toEqual({ kind: 'unavailable' })
    expect(dispatch(childRoot)).toEqual({ kind: 'unavailable' })
    expect(dispatch(existing)).toEqual({ kind: 'unavailable' })
  })

  test('require an explicitly compatible registration and preserve the internal continuation path', () => {
    const legacy = { kind: 'legacy' } as const
    expect(dispatch(existing, { registration: legacy })).toEqual({ kind: 'unavailable' })
    expect(dispatch(root, { registration: legacy })).toEqual({ kind: 'unavailable' })
    expect(dispatch(childRoot, { registration: legacy })).toEqual({ kind: 'unavailable' })
    expect(dispatch(existing, { registration: { ...versionedRegistration, supportedContracts: [] } })).toEqual({ kind: 'unavailable' })
    expect(dispatch(existing, {
      registration: { kind: 'internal', adapterVersion: epoch.convexAdapterVersion },
    })).toEqual({ kind: 'treatment', ref, epoch })
  })

  test.each([
    ['omitted registration', undefined],
    ['unknown registration kind', { kind: 'future_registration' }],
    ['omitted literal', { contract: undefined }],
    ['forged literal', { contract: 'learn-v2.teaching.v999' }],
    ['omitted adapter contract list', { supportedContracts: undefined }],
    ['contract list as a substring match', { supportedContracts: `prefix:${contract}:suffix` }],
    ['forged adapter contract list', { supportedContracts: ['learn-v2.teaching.v999'] }],
  ])('refuse malformed registration metadata in dispatch (%s)', (_label, fields) => {
    const registration = fields === undefined ? undefined : { ...versionedRegistration, ...fields }
    expectMalformedDispatchRefused({ ...validDispatchInput, registration })
    expect(config.lookup).not.toHaveBeenCalled()
  })

  test('require explicit approval for an exact same-epoch repair adapter', () => {
    const registration = { ...versionedRegistration, adapterVersion: 'adapter.fixture.repair' }
    expect(dispatch(existing, {
      registration: { ...registration, parityApprovedRepairEpochs: [{ epochId: ref.epochId, digest: ref.digest }] },
    })).toEqual({ kind: 'unavailable' })

    const repairable = learnTeachingEpochSchema.parse({
      ...epochInput,
      epochId: 'fixture.opaque.repairable',
      digest: `sha256:${'f'.repeat(64)}`,
      ownerPolicy: { sameEpochRepair: 'allow' },
    })
    const approvedRef = { epochId: repairable.epochId, digest: repairable.digest }
    const savedRef = { ...ref, ...approvedRef }
    const target = { ...existing, ref: savedRef }
    config.lookup.mockReturnValue(repairable)

    expect(dispatch(target, { registration })).toEqual({ kind: 'unavailable' })
    expect(dispatch(target, {
      registration: { ...registration, parityApprovedRepairEpochs: [{ ...approvedRef, digest: ref.digest }] },
    })).toEqual({ kind: 'unavailable' })
    expect(dispatch(target, {
      registration: { ...registration, parityApprovedRepairEpochs: [{ ...approvedRef, epochId: ref.epochId }] },
    })).toEqual({ kind: 'unavailable' })
    const approvedRepair = { ...registration, parityApprovedRepairEpochs: [approvedRef] }
    expect(dispatch(target, { registration: approvedRepair })).toEqual({ kind: 'treatment', ref: savedRef, epoch: repairable })
    expect(dispatch({ ...target, operation: 'reserve' }, { registration: approvedRepair })).toEqual({ kind: 'unavailable' })
    expect(dispatch({
      ...root,
      account: { kind: 'observed', membership: { arm: 'treatment', ref: savedRef } },
    }, { registration: approvedRepair })).toEqual({ kind: 'unavailable' })
    expect(dispatch({
      ...childRoot,
      parent: { ref: savedRef },
      account: { kind: 'observed', membership: { arm: 'treatment', ref: savedRef } },
    }, { registration: approvedRepair })).toEqual({ kind: 'unavailable' })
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

  test('require every blocking reason to be explicitly named in treatmentBaselineFallback and never downgrade stamped work', () => {
    const fallbackEpoch = (reasons: readonly ('controls_off' | 'unsupported_registration' | 'unstamped_parent')[]) =>
      learnTeachingEpochSchema.parse({
        ...epochInput,
        ownerPolicy: {
          treatmentBaselineFallback: { mode: 'allow', reasons },
        },
      })
    const legacy = { kind: 'legacy' } as const
    const mixedAdapter = { ...versionedRegistration, adapterVersion: 'adapter.fixture.v2' }
    const unstampedChild = { ...childRoot, parent: {} } as const

    // Default refuses every fallback reason.
    config.controls = {}
    expect(dispatch(root)).toEqual({ kind: 'unavailable' })
    config.controls = { phaseDAdmission: true, phaseDCanvasAdmission: true }
    expect(dispatch(root, { registration: legacy })).toEqual({ kind: 'unavailable' })
    expect(dispatch(root, { registration: mixedAdapter })).toEqual({ kind: 'unavailable' })
    expect(dispatch(unstampedChild)).toEqual({ kind: 'unavailable' })

    // controls_off alone falls back only when controls are off and registration is supported.
    config.lookup.mockReturnValue(fallbackEpoch(['controls_off']))
    config.controls = {}
    expect(dispatch(root)).toEqual({ kind: 'dev' })
    expect(dispatch(root, { pilotAllows: false })).toEqual({ kind: 'unavailable' })
    expect(dispatch(root, { storedWorkAllows: false })).toEqual({ kind: 'unavailable' })
    expect(dispatch(root, { registration: legacy })).toEqual({ kind: 'unavailable' })
    expect(dispatch(root, { registration: mixedAdapter })).toEqual({ kind: 'unavailable' })
    expect(dispatch(unstampedChild)).toEqual({ kind: 'unavailable' })
    expect(dispatch(childRoot)).toEqual({ kind: 'unavailable' })
    expect(dispatch({ ...existing, operation: 'reserve' })).toEqual({ kind: 'unavailable' })
    expect(dispatch(existing)).toMatchObject({ kind: 'treatment', ref })
    config.controls = { phaseDAdmission: true, phaseDCanvasAdmission: false }
    expect(dispatch({ ...root, operation: 'start_canvas_thread' })).toEqual({ kind: 'dev' })
    config.controls = { phaseDAdmission: 'true' as unknown as boolean, phaseDCanvasAdmission: false }
    expect(dispatch(root)).toEqual({ kind: 'unavailable' })
    config.controls = { phaseDAdmission: true, phaseDCanvasAdmission: 1 as unknown as boolean }
    expect(dispatch({ ...root, operation: 'start_canvas_thread' })).toEqual({ kind: 'unavailable' })

    // unsupported_registration alone falls back when controls are on and registration is incompatible.
    config.lookup.mockReturnValue(fallbackEpoch(['unsupported_registration']))
    config.controls = { phaseDAdmission: true, phaseDCanvasAdmission: true }
    expect(dispatch(root, { registration: legacy })).toEqual({ kind: 'dev' })
    expect(dispatch(root, { registration: mixedAdapter })).toEqual({ kind: 'dev' })
    expect(dispatch(childRoot, { registration: legacy })).toEqual({ kind: 'unavailable' })
    expect(dispatch(unstampedChild, { registration: legacy })).toEqual({ kind: 'unavailable' })
    expect(dispatch(existing, { registration: legacy })).toEqual({ kind: 'unavailable' })
    config.controls = {}
    expect(dispatch(root, { registration: legacy })).toEqual({ kind: 'unavailable' })

    // Both controls_off and unsupported_registration allow fresh roots when both apply.
    config.lookup.mockReturnValue(fallbackEpoch(['controls_off', 'unsupported_registration']))
    expect(dispatch(root, { registration: legacy })).toEqual({ kind: 'dev' })
    expect(dispatch(root, { registration: mixedAdapter })).toEqual({ kind: 'dev' })
    expect(dispatch(unstampedChild)).toEqual({ kind: 'unavailable' })

    // unstamped_parent allows a treatment member's child Blueprint inside a baseline Void only when all blocking reasons are listed.
    config.lookup.mockReturnValue(fallbackEpoch(['unstamped_parent']))
    config.controls = { phaseDAdmission: true, phaseDCanvasAdmission: true }
    expect(dispatch(unstampedChild)).toEqual({ kind: 'dev' })
    expect(dispatch({ ...unstampedChild, operation: 'fork_blueprint' })).toEqual({ kind: 'dev' })
    expect(dispatch(unstampedChild, { registration: legacy })).toEqual({ kind: 'unavailable' })
    config.controls = {}
    expect(dispatch(unstampedChild)).toEqual({ kind: 'unavailable' })

    // Even with every fallback reason approved, stamped parent work, existing reservations and prior guard refusals stay closed.
    config.lookup.mockReturnValue(fallbackEpoch(['controls_off', 'unsupported_registration', 'unstamped_parent']))
    expect(dispatch(unstampedChild, { registration: legacy })).toEqual({ kind: 'dev' })
    expect(dispatch(unstampedChild, { pilotAllows: false })).toEqual({ kind: 'unavailable' })
    expect(dispatch(childRoot)).toEqual({ kind: 'unavailable' })
    expect(dispatch(childRoot, { registration: legacy })).toEqual({ kind: 'unavailable' })
    expect(dispatch({ ...existing, operation: 'reserve' })).toEqual({ kind: 'unavailable' })
    expect(dispatch(existing)).toMatchObject({ kind: 'treatment', ref })
  })
})
