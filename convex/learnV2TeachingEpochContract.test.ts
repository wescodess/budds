import { beforeEach, describe, expect, test, vi } from 'vitest'
import { privacyDigest } from './lib/learnV2ResponsePrivacy'
import {
  computeLearnTeachingEpochDigest,
  LEARN_TEACHING_BASELINE_FALLBACK_REASONS,
  LEARN_TEACHING_CONTRACTS,
  LEARN_TEACHING_EXECUTION_REF_VERSION,
  LEARN_TEACHING_OWNER_DEFAULTS,
  learnTeachingBaselineFallbackReasonSchema,
  learnTeachingContractSchema,
  learnTeachingEpochSchema,
  learnTeachingExecutionRefSchema,
  learnTeachingProtocolRefSchema,
  sha256Hex,
  type LearnTeachingBaselineFallbackReason,
  type LearnTeachingEpochSnapshotInput,
} from './lib/learnV2TeachingEpochContract'
import { resolveLearnTeachingDispatch } from './lib/learnV2TeachingDispatch'
import { buildLearnTeachingEpochRegistry } from './lib/learnV2TeachingEpochRegistry'
import { LEARN_TEACHING_FIELD_CLASSIFICATION } from './lib/learnV2TeachingFieldClassification'

const config = vi.hoisted(() => ({
  controls: undefined as { phaseDAdmission?: unknown, phaseDCanvasAdmission?: unknown } | undefined,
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
        return (config.controls ?? registry.LEARN_TEACHING_ADMISSION_CONTROLS).phaseDAdmission as boolean | undefined
      },
      get phaseDCanvasAdmission() {
        return (config.controls ?? registry.LEARN_TEACHING_ADMISSION_CONTROLS).phaseDCanvasAdmission as boolean | undefined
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
const epochSnapshot: LearnTeachingEpochSnapshotInput = {
  epochId: 'fixture.opaque.1',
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

type EpochOverrides = Omit<Partial<LearnTeachingEpochSnapshotInput>, 'policies'> & {
  policies?: Partial<LearnTeachingEpochSnapshotInput['policies']>
}

function makeEpoch(overrides: EpochOverrides = {}) {
  const snapshot: LearnTeachingEpochSnapshotInput = {
    ...epochSnapshot,
    ...overrides,
    policies: overrides.policies ? { ...epochSnapshot.policies, ...overrides.policies } : epochSnapshot.policies,
  }
  return learnTeachingEpochSchema.parse({
    ...snapshot,
    digest: computeLearnTeachingEpochDigest(snapshot),
  })
}

function makeExecutionRef(targetEpoch: { epochId: string, digest: string }) {
  return learnTeachingExecutionRefSchema.parse({
    version: LEARN_TEACHING_EXECUTION_REF_VERSION,
    kind: 'treatment',
    epochId: targetEpoch.epochId,
    digest: targetEpoch.digest,
  })
}

const epochInput = {
  ...epochSnapshot,
  digest: computeLearnTeachingEpochDigest(epochSnapshot),
}
const epoch = learnTeachingEpochSchema.parse(epochInput)
const ref = makeExecutionRef(epoch)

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

  test('require a closed literal and a complete set of policy pins in a treatment snapshot', async () => {
    expect(LEARN_TEACHING_CONTRACTS).toEqual(['learn-v2.teaching.v1'])
    expect(learnTeachingContractSchema.parse('learn-v2.teaching.v1')).toBe('learn-v2.teaching.v1')
    expect(learnTeachingContractSchema.safeParse(undefined).success).toBe(false)
    expect(learnTeachingContractSchema.safeParse('learn-v2.teaching.v999').success).toBe(false)
    expect(learnTeachingContractSchema.safeParse(`prefix:${contract}:suffix`).success).toBe(false)
    expect(learnTeachingContractSchema.safeParse(` ${contract} `).success).toBe(false)
    const { digest: _digest, ...baseSnapshot } = epoch
    const emptyContractsDigest = await privacyDigest({ ...baseSnapshot, supportedContracts: [] })
    expect(learnTeachingEpochSchema.safeParse({
      ...baseSnapshot,
      supportedContracts: [],
      digest: emptyContractsDigest,
    }).success).toBe(false)
    expect(() => computeLearnTeachingEpochDigest({ ...epochSnapshot, supportedContracts: [] })).toThrow()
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
    const other = makeEpoch({ policies: { generator: 'generator.v2' } })
    const second = makeEpoch({ epochId: 'fixture.opaque.2', policies: { generator: 'generator.v2' } })
    expect(other.digest).not.toBe(epoch.digest)
    expect(() => buildLearnTeachingEpochRegistry([epoch, other])).toThrow('Duplicate teaching epoch ID')
    const registry = buildLearnTeachingEpochRegistry([epoch, second])
    expect(registry.size).toBe(2)
    expect(registry.lookup(epoch.epochId, epoch.digest)).toEqual(epoch)
    expect(registry.lookup(epoch.epochId, other.digest)).toBeNull()
    expect(registry.lookup(second.epochId, second.digest)).toEqual(second)
  })

  test('match NIST FIPS 180-4 and Web Crypto SHA-256 across standard and block-boundary inputs', async () => {
    const webCryptoSha256Hex = async (text: string) => {
      const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
      return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('')
    }

    expect(sha256Hex('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855')
    expect(sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')

    for (const sample of ['', 'abc', 'a'.repeat(55), 'a'.repeat(56), 'a'.repeat(64), 'é'.repeat(28)]) {
      expect(sha256Hex(sample)).toBe(await webCryptoSha256Hex(sample))
    }
  })

  test('verify canonical SHA-256 snapshot digest independently of key order and defaults', async () => {
    const { digest, ...normalizedSnapshot } = epoch
    expect(digest).toBe(await privacyDigest(normalizedSnapshot))

    const reorderedSnapshot: LearnTeachingEpochSnapshotInput = {
      ownerPolicy: {
        treatmentBaselineFallback: LEARN_TEACHING_OWNER_DEFAULTS.treatmentBaselineFallback,
        sameEpochRepair: LEARN_TEACHING_OWNER_DEFAULTS.sameEpochRepair,
        treatmentMeasurementEnrollment: LEARN_TEACHING_OWNER_DEFAULTS.treatmentMeasurementEnrollment,
      },
      measurementProtocol: {
        digest: protocol.digest,
        baselineSha: protocol.baselineSha,
        cohortVersion: protocol.cohortVersion,
        epoch: protocol.epoch,
        version: protocol.version,
      },
      policies: Object.fromEntries(Object.entries(epochSnapshot.policies).reverse()) as LearnTeachingEpochSnapshotInput['policies'],
      convexAdapterVersion: epochSnapshot.convexAdapterVersion,
      supportedContracts: [contract],
      arm: epochSnapshot.arm,
      epochId: epochSnapshot.epochId,
    }
    expect(computeLearnTeachingEpochDigest(reorderedSnapshot)).toBe(digest)

    const bareHexDigest = digest.slice('sha256:'.length)
    expect(learnTeachingEpochSchema.safeParse({ ...epoch, digest: bareHexDigest }).success).toBe(false)
    expect(() => buildLearnTeachingEpochRegistry([{ ...epoch, digest: bareHexDigest }])).toThrow('Teaching epoch digest mismatch')
  })

  test('reject any changed policy or snapshot field reusing a prior digest when building the registry', () => {
    const changedPolicy = { ...epoch, policies: { ...epoch.policies, generator: 'generator.v2' } }
    expect(learnTeachingEpochSchema.safeParse(changedPolicy).success).toBe(false)
    expect(() => buildLearnTeachingEpochRegistry([changedPolicy])).toThrow('Teaching epoch digest mismatch')

    const tamperedSnapshots = [
      { ...epoch, epochId: 'fixture.opaque.2' },
      { ...epoch, arm: 'baseline' as const },
      { ...epoch, convexAdapterVersion: 'adapter.fixture.v2' },
      { ...epoch, measurementProtocol: null },
      { ...epoch, measurementProtocol: { ...protocol, version: 'measurement.fixture.v2' } },
      { ...epoch, measurementProtocol: { ...protocol, epoch: 'measurement-fixture-2' } },
      { ...epoch, measurementProtocol: { ...protocol, cohortVersion: 'cohort.fixture.v2' } },
      { ...epoch, measurementProtocol: { ...protocol, baselineSha: 'e'.repeat(40) } },
      { ...epoch, measurementProtocol: { ...protocol, digest: `sha256:${'e'.repeat(64)}` } },
      { ...epoch, ownerPolicy: { ...epoch.ownerPolicy, treatmentMeasurementEnrollment: 'allow' as const } },
      { ...epoch, ownerPolicy: { ...epoch.ownerPolicy, sameEpochRepair: 'allow' as const } },
      { ...epoch, ownerPolicy: { ...epoch.ownerPolicy, treatmentBaselineFallback: { mode: 'allow' as const, reasons: ['controls_off' as const] } } },
      ...Object.entries(epoch.policies).map(([slot, value]) => ({
        ...epoch,
        policies: { ...epoch.policies, [slot]: `${value}.next` },
      })),
    ]
    for (const tampered of tamperedSnapshots) {
      expect(learnTeachingEpochSchema.safeParse(tampered).success).toBe(false)
      expect(() => buildLearnTeachingEpochRegistry([tampered])).toThrow('Teaching epoch digest mismatch')
    }

    const fallbackAllowed = makeEpoch({
      epochId: 'fixture.fallback.tamper',
      ownerPolicy: { treatmentBaselineFallback: { mode: 'allow', reasons: ['controls_off'] } },
    })
    const tamperedFallbackReasons = {
      ...fallbackAllowed,
      ownerPolicy: {
        ...fallbackAllowed.ownerPolicy,
        treatmentBaselineFallback: { mode: 'allow' as const, reasons: ['controls_off' as const, 'unsupported_registration' as const] },
      },
    }
    expect(learnTeachingEpochSchema.safeParse(tamperedFallbackReasons).success).toBe(false)
    expect(() => buildLearnTeachingEpochRegistry([tamperedFallbackReasons])).toThrow('Teaching epoch digest mismatch')

    const baselineWithContract = makeEpoch({ epochId: 'fixture.baseline.1', arm: 'baseline', supportedContracts: [contract] })
    const baselineWithoutContract = { ...baselineWithContract, supportedContracts: [] }
    expect(learnTeachingEpochSchema.safeParse(baselineWithoutContract).success).toBe(false)
    expect(() => buildLearnTeachingEpochRegistry([baselineWithoutContract])).toThrow('Teaching epoch digest mismatch')
  })

  test('reject changes to a previously approved epoch ID and preserve saved work policy', () => {
    const initialRegistry = buildLearnTeachingEpochRegistry([epoch])
    expect(initialRegistry.lookup(epoch.epochId, epoch.digest)?.policies.generator).toBe('generator.v1')

    const priorApprovedRefs = [{ epochId: epoch.epochId, digest: epoch.digest }]
    const bareHexPriorRef = { epochId: epoch.epochId, digest: epoch.digest.slice('sha256:'.length) }
    expect(() => buildLearnTeachingEpochRegistry([epoch], [bareHexPriorRef]))
      .toThrow('Teaching epoch digest must use the sha256: prefix')

    const changedSameId = makeEpoch({ policies: { generator: 'generator.v2' } })
    expect(() => buildLearnTeachingEpochRegistry([changedSameId], priorApprovedRefs))
      .toThrow(`Previously approved teaching epoch changed or removed: ${epoch.epochId}`)
    expect(() => buildLearnTeachingEpochRegistry([], priorApprovedRefs))
      .toThrow(`Previously approved teaching epoch changed or removed: ${epoch.epochId}`)
    expect(() => buildLearnTeachingEpochRegistry([epoch], [...priorApprovedRefs, ...priorApprovedRefs]))
      .toThrow(`Duplicate prior teaching epoch ID: ${epoch.epochId}`)

    // Even if rebuilt with a recomputed digest under the same epoch ID, the saved pair is refused.
    const replacedRegistry = buildLearnTeachingEpochRegistry([changedSameId])
    expect(replacedRegistry.lookup(epoch.epochId, epoch.digest)).toBeNull()

    // A changed treatment gets a new epoch ID and digest while the approved epoch keeps its policy.
    const nextTreatment = makeEpoch({ epochId: 'fixture.opaque.2', policies: { generator: 'generator.v2' } })
    const appendedRegistry = buildLearnTeachingEpochRegistry([epoch, nextTreatment], priorApprovedRefs)
    expect(appendedRegistry.size).toBe(2)
    expect(appendedRegistry.lookup(epoch.epochId, epoch.digest)?.policies.generator).toBe('generator.v1')
    expect(appendedRegistry.lookup(nextTreatment.epochId, nextTreatment.digest)?.policies.generator).toBe('generator.v2')
  })

  test('isolate stored frozen snapshots from post-build caller mutations', () => {
    const mutableSnapshot = {
      epochId: 'fixture.mutable.1',
      arm: 'treatment' as const,
      supportedContracts: [contract],
      convexAdapterVersion: epochSnapshot.convexAdapterVersion,
      policies: { ...epochSnapshot.policies },
      measurementProtocol: { ...protocol },
      ownerPolicy: {
        treatmentMeasurementEnrollment: 'refuse' as const,
        sameEpochRepair: 'refuse' as const,
        treatmentBaselineFallback: {
          mode: 'allow' as const,
          reasons: ['controls_off' as const],
        },
      },
    }
    const expectedDigest = computeLearnTeachingEpochDigest(mutableSnapshot)
    const mutableInput = { ...mutableSnapshot, digest: expectedDigest }
    const expectedSnapshot = structuredClone(mutableInput)
    const registry = buildLearnTeachingEpochRegistry([mutableInput])

    mutableInput.epochId = 'fixture.mutated'
    mutableInput.convexAdapterVersion = 'adapter.mutated'
    mutableInput.supportedContracts.length = 0
    mutableInput.policies.generator = 'generator.mutated'
    mutableInput.measurementProtocol.version = 'measurement.mutated'
    mutableInput.ownerPolicy.sameEpochRepair = 'allow' as unknown as 'refuse'
    mutableInput.ownerPolicy.treatmentBaselineFallback.reasons.push('unsupported_registration' as unknown as 'controls_off')

    const stored = registry.lookup(expectedSnapshot.epochId, expectedDigest)
    expect(stored).toEqual(expectedSnapshot)
    expect(Object.isFrozen(stored)).toBe(true)
    expect(Object.isFrozen(stored?.supportedContracts)).toBe(true)
    expect(Object.isFrozen(stored?.policies)).toBe(true)
    expect(Object.isFrozen(stored?.measurementProtocol)).toBe(true)
    expect(Object.isFrozen(stored?.ownerPolicy)).toBe(true)
    expect(Object.isFrozen(stored?.ownerPolicy.treatmentBaselineFallback)).toBe(true)
    if (stored && stored.ownerPolicy.treatmentBaselineFallback !== 'refuse') {
      expect(Object.isFrozen(stored.ownerPolicy.treatmentBaselineFallback.reasons)).toBe(true)
    }
  })

  test('freeze the snapshot and default each owner slot to refusal', () => {
    expect(epoch.ownerPolicy).toEqual(LEARN_TEACHING_OWNER_DEFAULTS)
    for (const value of [epoch, epoch.policies, epoch.supportedContracts, epoch.measurementProtocol, epoch.ownerPolicy, ref]) {
      expect(Object.isFrozen(value)).toBe(true)
    }
    const nextEpoch = makeEpoch({
      epochId: 'fixture.opaque.2',
      policies: { help: 'help.v2' },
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

    const allowed = makeEpoch({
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

  test('ship M1 Closed-Beta controls and frozen initial epoch while routing observed ordinary traffic to dev', async () => {
    const registry = await vi.importActual<typeof import('./lib/learnV2TeachingEpochRegistry')>(
      './lib/learnV2TeachingEpochRegistry',
    )
    expect(registry.LEARN_TEACHING_ADMISSION_CONTROLS).toEqual({
      phaseDAdmission: true,
      phaseDCanvasAdmission: true,
      phaseEAdmission: true,
    })
    expect(Object.isFrozen(registry.LEARN_TEACHING_ADMISSION_CONTROLS)).toBe(true)
    expect(registry.APPROVED_LEARN_TEACHING_EPOCHS).toEqual([
      registry.INITIAL_M1_CLOSED_BETA_TEACHING_EPOCH,
    ])
    expect(Object.isFrozen(registry.APPROVED_LEARN_TEACHING_EPOCHS)).toBe(true)
    expect(registry.PRIOR_APPROVED_LEARN_TEACHING_EPOCH_REFS).toEqual([
      {
        epochId: registry.M1_CLOSED_BETA_TEACHING_EPOCH_ID,
        digest: registry.M1_CLOSED_BETA_TEACHING_EPOCH_DIGEST,
      },
    ])
    expect(Object.isFrozen(registry.PRIOR_APPROVED_LEARN_TEACHING_EPOCH_REFS)).toBe(true)
    for (const priorRef of registry.PRIOR_APPROVED_LEARN_TEACHING_EPOCH_REFS) {
      expect(Object.isFrozen(priorRef)).toBe(true)
      expect(registry.FROZEN_LEARN_TEACHING_EPOCH_REGISTRY.lookup(priorRef.epochId, priorRef.digest)).not.toBeNull()
    }
    expect(
      registry.buildLearnTeachingEpochRegistry(
        registry.APPROVED_LEARN_TEACHING_EPOCHS,
        registry.PRIOR_APPROVED_LEARN_TEACHING_EPOCH_REFS,
      ).size,
    ).toBe(registry.FROZEN_LEARN_TEACHING_EPOCH_REGISTRY.size)
    expect(registry.FROZEN_LEARN_TEACHING_EPOCH_REGISTRY.size).toBe(1)
    expect(
      registry.getFrozenLearnTeachingEpoch(
        registry.M1_CLOSED_BETA_TEACHING_EPOCH_ID,
        registry.M1_CLOSED_BETA_TEACHING_EPOCH_DIGEST,
      ),
    ).toEqual(registry.INITIAL_M1_CLOSED_BETA_TEACHING_EPOCH)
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
    { phaseDAdmission: 'true', phaseDCanvasAdmission: true },
    { phaseDAdmission: 1, phaseDCanvasAdmission: true },
  ])('refuse new reservations with missing, false or non-boolean admission controls and continue saved work (%j)', (controls) => {
    config.controls = controls
    expect(dispatch(root)).toEqual({ kind: 'unavailable' })
    expect(dispatch({ ...root, operation: 'start_canvas_thread' })).toEqual({ kind: 'unavailable' })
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

  test.each([undefined, false, 1, 'true'])('require exact boolean Canvas admission for new work when Canvas control is %j', (phaseDCanvasAdmission) => {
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
    { ...epoch, policies: { ...epoch.policies, generator: 'generator.v2' } },
    { ...epoch, supportedContracts: [] },
    { ...epoch, policies: {} },
    { ...epoch, ownerPolicy: { ...epoch.ownerPolicy, treatmentBaselineFallback: 'allow' } },
  ])('refuse unknown, mismatched or incomplete snapshots (%j)', (snapshot) => {
    config.lookup.mockReturnValue(snapshot)
    expect(dispatch(root)).toEqual({ kind: 'unavailable' })
    expect(dispatch(childRoot)).toEqual({ kind: 'unavailable' })
    expect(dispatch(existing)).toEqual({ kind: 'unavailable' })
  })

  const otherEpoch = makeEpoch({ epochId: 'fixture.opaque.other' })
  test.each([
    [
      'different epochId with matching digest',
      otherEpoch,
      makeExecutionRef({ epochId: epoch.epochId, digest: otherEpoch.digest }),
    ],
    [
      'same epochId with different digest',
      makeEpoch({ policies: { generator: 'generator.v2' } }),
      ref,
    ],
  ])('refuse validly digested mismatched snapshots returned from lookup (%s)', (_label, snapshot, targetRef) => {
    expect(learnTeachingEpochSchema.safeParse(snapshot).success).toBe(true)
    config.lookup.mockReturnValue(snapshot)
    expect(dispatch({ ...root, account: { kind: 'observed', membership: { arm: 'treatment', ref: targetRef } } }))
      .toEqual({ kind: 'unavailable' })
    expect(dispatch({ ...existing, ref: targetRef })).toEqual({ kind: 'unavailable' })
  })

  test('refuse a validly digested baseline snapshot for a treatment execution reference', () => {
    const baselineEpoch = makeEpoch({ epochId: 'fixture.baseline.ref', arm: 'baseline' })
    const baselineRef = makeExecutionRef(baselineEpoch)
    config.lookup.mockReturnValue(baselineEpoch)
    expect(dispatch({ ...root, account: { kind: 'observed', membership: { arm: 'treatment', ref: baselineRef } } }))
      .toEqual({ kind: 'unavailable' })
    expect(dispatch({ ...existing, ref: baselineRef })).toEqual({ kind: 'unavailable' })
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
    ['padded literal', { contract: `prefix:${contract}:suffix` }],
    ['whitespace-padded literal', { contract: ` ${contract} ` }],
    ['omitted adapter contract list', { supportedContracts: undefined }],
    ['contract list as a substring match', { supportedContracts: `prefix:${contract}:suffix` }],
    ['padded adapter contract entry', { supportedContracts: [`prefix:${contract}:suffix`] }],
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

    const repairable = makeEpoch({
      epochId: 'fixture.opaque.repairable',
      ownerPolicy: { sameEpochRepair: 'allow' },
    })
    const approvedRef = { epochId: repairable.epochId, digest: repairable.digest }
    const savedRef = makeExecutionRef(repairable)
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

  test('require a separate treatment enrollment slot and Phase C protocol reference', async () => {
    const enrollment = { ...existing, operation: 'enroll_measurement' } as const
    expect(dispatch(enrollment)).toEqual({ kind: 'unavailable' })
    const allowed = makeEpoch({
      epochId: 'fixture.opaque.enrollment',
      ownerPolicy: { treatmentMeasurementEnrollment: 'allow' },
    })
    const allowedRef = makeExecutionRef(allowed)
    const allowedEnrollment = { ...existing, operation: 'enroll_measurement', ref: allowedRef } as const
    const { digest: _digest, ...allowedSnapshot } = allowed
    const protocollessDigest = await privacyDigest({ ...allowedSnapshot, measurementProtocol: null })
    const protocollessEpoch = { ...allowedSnapshot, measurementProtocol: null, digest: protocollessDigest }
    const protocollessRef = makeExecutionRef({ epochId: allowed.epochId, digest: protocollessDigest })
    config.lookup.mockReturnValue(protocollessEpoch)
    expect(dispatch({ ...existing, operation: 'enroll_measurement', ref: protocollessRef })).toEqual({ kind: 'unavailable' })
    config.lookup.mockReturnValue(allowed)
    expect(dispatch(allowedEnrollment)).toMatchObject({ kind: 'treatment', epoch: { measurementProtocol: protocol } })
    config.controls = {}
    expect(dispatch(allowedEnrollment)).toEqual({ kind: 'unavailable' })
  })

  test('require every blocking reason to be explicitly named in treatmentBaselineFallback and never downgrade stamped work', () => {
    const useFallbackEpoch = (reasons: readonly LearnTeachingBaselineFallbackReason[]) => {
      const fallback = makeEpoch({
        epochId: `fixture.opaque.fallback.${reasons.join('.')}`,
        ownerPolicy: {
          treatmentBaselineFallback: { mode: 'allow', reasons },
        },
      })
      const fallbackRef = makeExecutionRef(fallback)
      config.lookup.mockReturnValue(fallback)
      return {
        fallbackRef,
        fallbackRoot: {
          ...root,
          account: { kind: 'observed' as const, membership: { arm: 'treatment' as const, ref: fallbackRef } },
        },
        fallbackChildRoot: {
          ...childRoot,
          parent: { ref: fallbackRef },
          account: { kind: 'observed' as const, membership: { arm: 'treatment' as const, ref: fallbackRef } },
        },
        fallbackUnstampedChild: {
          ...childRoot,
          parent: {},
          account: { kind: 'observed' as const, membership: { arm: 'treatment' as const, ref: fallbackRef } },
        },
        fallbackExisting: { ...existing, ref: fallbackRef },
      }
    }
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
    {
      const { fallbackRef, fallbackRoot, fallbackChildRoot, fallbackUnstampedChild, fallbackExisting } = useFallbackEpoch(['controls_off'])
      config.controls = {}
      expect(dispatch(fallbackRoot)).toEqual({ kind: 'dev' })
      expect(dispatch(fallbackRoot, { pilotAllows: false })).toEqual({ kind: 'unavailable' })
      expect(dispatch(fallbackRoot, { storedWorkAllows: false })).toEqual({ kind: 'unavailable' })
      expect(dispatch(fallbackRoot, { registration: legacy })).toEqual({ kind: 'unavailable' })
      expect(dispatch(fallbackRoot, { registration: mixedAdapter })).toEqual({ kind: 'unavailable' })
      expect(dispatch(fallbackUnstampedChild)).toEqual({ kind: 'unavailable' })
      expect(dispatch(fallbackChildRoot)).toEqual({ kind: 'unavailable' })
      expect(dispatch({ ...fallbackExisting, operation: 'reserve' })).toEqual({ kind: 'unavailable' })
      expect(dispatch(fallbackExisting)).toMatchObject({ kind: 'treatment', ref: fallbackRef })
      config.controls = { phaseDAdmission: true, phaseDCanvasAdmission: false }
      expect(dispatch({ ...fallbackRoot, operation: 'start_canvas_thread' })).toEqual({ kind: 'dev' })
      config.controls = { phaseDAdmission: 'true', phaseDCanvasAdmission: false }
      expect(dispatch(fallbackRoot)).toEqual({ kind: 'unavailable' })
      config.controls = { phaseDAdmission: true, phaseDCanvasAdmission: 1 }
      expect(dispatch({ ...fallbackRoot, operation: 'start_canvas_thread' })).toEqual({ kind: 'unavailable' })
    }

    // unsupported_registration alone falls back when controls are on and registration is incompatible.
    {
      const { fallbackRoot, fallbackChildRoot, fallbackUnstampedChild, fallbackExisting } = useFallbackEpoch(['unsupported_registration'])
      config.controls = { phaseDAdmission: true, phaseDCanvasAdmission: true }
      expect(dispatch(fallbackRoot, { registration: legacy })).toEqual({ kind: 'dev' })
      expect(dispatch(fallbackRoot, { registration: mixedAdapter })).toEqual({ kind: 'dev' })
      expect(dispatch(fallbackChildRoot, { registration: legacy })).toEqual({ kind: 'unavailable' })
      expect(dispatch(fallbackUnstampedChild, { registration: legacy })).toEqual({ kind: 'unavailable' })
      expect(dispatch(fallbackExisting, { registration: legacy })).toEqual({ kind: 'unavailable' })
      config.controls = {}
      expect(dispatch(fallbackRoot, { registration: legacy })).toEqual({ kind: 'unavailable' })
    }

    // Both controls_off and unsupported_registration allow fresh roots when both apply.
    {
      const { fallbackRoot, fallbackUnstampedChild } = useFallbackEpoch(['controls_off', 'unsupported_registration'])
      expect(dispatch(fallbackRoot, { registration: legacy })).toEqual({ kind: 'dev' })
      expect(dispatch(fallbackRoot, { registration: mixedAdapter })).toEqual({ kind: 'dev' })
      expect(dispatch(fallbackUnstampedChild)).toEqual({ kind: 'unavailable' })
    }

    // unstamped_parent allows a treatment member's child Blueprint inside a baseline Void only when all blocking reasons are listed.
    {
      const { fallbackUnstampedChild } = useFallbackEpoch(['unstamped_parent'])
      config.controls = { phaseDAdmission: true, phaseDCanvasAdmission: true }
      expect(dispatch(fallbackUnstampedChild)).toEqual({ kind: 'dev' })
      expect(dispatch({ ...fallbackUnstampedChild, operation: 'fork_blueprint' })).toEqual({ kind: 'dev' })
      expect(dispatch(fallbackUnstampedChild, { registration: legacy })).toEqual({ kind: 'unavailable' })
      config.controls = {}
      expect(dispatch(fallbackUnstampedChild)).toEqual({ kind: 'unavailable' })
    }

    // Even with every fallback reason approved, stamped parent work, existing reservations and prior guard refusals stay closed.
    {
      const { fallbackRef, fallbackChildRoot, fallbackUnstampedChild, fallbackExisting } = useFallbackEpoch([
        'controls_off',
        'unsupported_registration',
        'unstamped_parent',
      ])
      expect(dispatch(fallbackUnstampedChild, { registration: legacy })).toEqual({ kind: 'dev' })
      expect(dispatch(fallbackUnstampedChild, { pilotAllows: false })).toEqual({ kind: 'unavailable' })
      expect(dispatch(fallbackChildRoot)).toEqual({ kind: 'unavailable' })
      expect(dispatch(fallbackChildRoot, { registration: legacy })).toEqual({ kind: 'unavailable' })
      expect(dispatch({ ...fallbackExisting, operation: 'reserve' })).toEqual({ kind: 'unavailable' })
      expect(dispatch(fallbackExisting)).toMatchObject({ kind: 'treatment', ref: fallbackRef })
    }
  })
})
