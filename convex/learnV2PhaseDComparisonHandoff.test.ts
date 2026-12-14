import { afterEach, describe, expect, test, vi } from 'vitest'
import type { Id } from './_generated/dataModel'
import {
  FALSE_MASTERY_NEXT_DELAYED_VERSION,
  LEARN_REPORT_PUBLICATION_POLICY_VERSION,
  LEARN_V2_MEASUREMENT_REPORT_CODE_VERSION,
  LEARN_V2_MEASUREMENT_REPORT_QUERY_VERSION,
  LEARN_V2_MEASUREMENT_REPORT_SOURCE_VERSION,
  LEARN_V2_MEASUREMENT_REPORT_VERSION,
  VERIFIED_LEARNING_GAIN_VERSION,
} from '../shared/learn-v2-measurement-report'
import { publishLearnReportCell } from '../shared/learn-v2-measurement-report-policy'
import { LEARN_MEASUREMENT_CAPABILITIES } from '../shared/learn-v2-measurement-storage-manifest'
import { partialMeasurementReportCell } from '../tests/fixtures/learn-v2-measurement-report'
import {
  getFrozenLearnMeasurementProtocol,
  learnMeasurementProtocolSchema,
  type LearnMeasurementProtocol,
} from './lib/learnV2MeasurementAssignment'
import {
  buildPhaseDLiveComparisonHandoff,
  LEARN_V2_PHASE_D_COMPARISON_HANDOFF_VERSION,
  OWNER_APPROVED_TODAY_BASELINE_PROTOCOL,
  PHASE_D_LIVE_EVIDENCE_UNVERIFIED_STATUS,
  type PhaseDComparisonFlow,
  type PhaseDSealedPublishedReport,
} from './lib/learnV2PhaseDComparisonHandoff'
import {
  computeLearnTeachingEpochDigest,
  LEARN_TEACHING_CONTRACTS,
  LEARN_TEACHING_OWNER_DEFAULTS,
  learnTeachingEpochSchema,
} from './lib/learnV2TeachingEpochContract'
import { HAS_APPROVED_LEARN_TEACHING_EPOCHS } from './lib/learnV2TeachingEpochFlag'
import {
  APPROVED_LEARN_TEACHING_EPOCHS,
  LEARN_TEACHING_ADMISSION_CONTROLS,
} from './lib/learnV2TeachingEpochRegistry'
import { LEARN_TEACHING_CONVEX_ADAPTER_VERSION } from './lib/learnV2TeachingExecution'

const FULL_DISCLOSURE = {
  cell: true,
  attrition: true,
  replacements: true,
  sensitivity: true,
  allocations: true,
}

const SUPPRESSED_DISCLOSURE = {
  cell: false,
  attrition: false,
  replacements: false,
  sensitivity: false,
  allocations: false,
}

function makeManifest(
  reportRunId: string,
  overrides: {
    syntheticEvidence?: boolean
    sourceCoverage?: PhaseDSealedPublishedReport['provenance']['sourceCoverage']
    codeVersion?: string
    protocolVersion?: string
    cohortVersion?: string
  } = {},
): PhaseDSealedPublishedReport {
  return {
    version: LEARN_V2_MEASUREMENT_REPORT_VERSION,
    status: 'sealed',
    reportRunId: reportRunId as Id<'learnMeasurementReportRuns'>,
    query: {
      version: LEARN_V2_MEASUREMENT_REPORT_QUERY_VERSION,
      cohortVersion: overrides.cohortVersion ?? 'cohort.d12.v1',
      epoch: 'epoch.d12.v1',
      protocolVersion: overrides.protocolVersion ?? 'protocol.d12.v1',
      enrollmentStartAt: Date.UTC(2026, 9, 1),
      enrollmentEndAt: Date.UTC(2026, 9, 15),
      cutoff: Date.UTC(2026, 10, 1),
    },
    provenance: {
      kind: 'aggregate_snapshot',
      sourceVersion: LEARN_V2_MEASUREMENT_REPORT_SOURCE_VERSION,
      queryVersion: LEARN_V2_MEASUREMENT_REPORT_QUERY_VERSION,
      adapterVersion: 'adapter.v1',
      codeVersion: overrides.codeVersion ?? LEARN_V2_MEASUREMENT_REPORT_CODE_VERSION,
      publicationPolicyVersion: LEARN_REPORT_PUBLICATION_POLICY_VERSION,
      rosterDigest: `sha256:${'a'.repeat(64)}`,
      inputDigest: `sha256:${'b'.repeat(64)}`,
      cutoff: Date.UTC(2026, 10, 1),
      extractionStartedAt: Date.UTC(2026, 10, 1, 1),
      extractionEndedAt: Date.UTC(2026, 10, 1, 2),
      sourceCoverage: overrides.sourceCoverage ?? 'complete',
      episodeCount: null,
      inputBytes: null,
      bootstrapSeed: `sha256:${'c'.repeat(64)}`,
      bootstrapReplicates: 10000,
    },
    ...(overrides.syntheticEvidence ? { syntheticEvidence: true } : {}),
  }
}

function makeTreatmentPin(epochId = 'd12-governance-test-epoch-v1') {
  const [contract] = LEARN_TEACHING_CONTRACTS
  const snapshot = {
    epochId,
    arm: 'treatment' as const,
    supportedContracts: [contract],
    convexAdapterVersion: LEARN_TEACHING_CONVEX_ADAPTER_VERSION,
    policies: {
      prerequisite: 'prerequisite.d12.v1',
      calibration: 'calibration.d12.v1',
      learnerBrief: 'learner-brief.d12.v1',
      practiceExposure: 'practice-exposure.d12.v1',
      candidateCoverage: 'candidate-coverage.d12.v1',
      generator: 'generator.d12.v1',
      verifier: 'verifier.d12.v1',
      content: 'content.d12.v1',
      sourceLineage: 'source-lineage.d12.v1',
      help: 'help.d12.v1',
      scheduling: 'scheduling.d12.v1',
      reflow: 'reflow.d12.v1',
      replacement: 'replacement.d12.v1',
      transition: 'transition.d12.v1',
      scorer: 'scorer.d12.v1',
      renderer: 'renderer.d12.v1',
    },
    measurementProtocol: null,
  }
  const epoch = learnTeachingEpochSchema.parse({
    ...snapshot,
    digest: computeLearnTeachingEpochDigest(snapshot),
  })
  return {
    arm: 'treatment' as const,
    epochId: epoch.epochId,
    epochDigest: epoch.digest,
    contractVersion: contract,
  }
}

function makePublishedGainCell(
  flow: PhaseDComparisonFlow,
  suppressed = false,
  checkSurface?: 'today' | 'canvas',
) {
  const cell = partialMeasurementReportCell()
  cell.metric = VERIFIED_LEARNING_GAIN_VERSION
  cell.stratum.flow = flow
  cell.stratum.checkSurface = checkSurface ?? (flow === 'v2_canvas' ? 'canvas' : 'today')
  cell.counts.considered = 20
  cell.counts.maturedEpisodes = 14
  cell.counts.operationallyEligible = 12
  cell.counts.acceptedColdSubmissions = 14
  cell.counts.validColdScores = 13
  cell.counts.acceptedSubmissions = 11
  cell.counts.validDelayedScores = 10
  cell.counts.comparablePairs = 10
  cell.counts.dispositions.valid_scored = 10
  cell.counts.dispositions.missing_cold = 1
  cell.counts.dispositions.missing_delayed = 2
  cell.counts.dispositions.abandoned = 1
  cell.counts.dispositions.assisted_contaminated = 1
  cell.counts.dispositions.invalid_item_novelty = 1
  cell.counts.dispositions.scoring_pending = 1
  cell.counts.dispositions.reconciliation_required = 2
  cell.counts.scoredEvidenceExcluded = 1
  cell.counts.distinctLearners = {
    maturedEpisodes: 14,
    operationallyEligible: 12,
    acceptedSubmissions: 11,
    validDelayedScores: 10,
    validColdScores: 13,
    comparablePairs: 10,
    maturedClaims: 0,
    checkedClaims: 0,
    failedClaims: 0,
  }
  return publishLearnReportCell(cell, suppressed ? SUPPRESSED_DISCLOSURE : FULL_DISCLOSURE)
}

function makePublishedFalseMasteryCell(flow: PhaseDComparisonFlow) {
  const cell = partialMeasurementReportCell()
  cell.metric = FALSE_MASTERY_NEXT_DELAYED_VERSION
  cell.stratum.flow = flow
  cell.stratum.checkSurface = flow === 'v2_canvas' ? 'canvas' : 'today'
  cell.counts.considered = 17
  cell.counts.notAdmitted = 1
  cell.counts.maturedEpisodes = 16
  cell.counts.operationallyEligible = 13
  cell.counts.acceptedColdSubmissions = 0
  cell.counts.validColdScores = 0
  cell.counts.acceptedSubmissions = 12
  cell.counts.validDelayedScores = 11
  cell.counts.comparablePairs = 0
  cell.counts.maturedClaims = 15
  cell.counts.acceptedClaims = 12
  cell.counts.checkedClaims = 11
  cell.counts.failedClaims = 3
  cell.counts.dispositions.valid_scored = 11
  cell.counts.dispositions.missing_delayed = 2
  cell.counts.dispositions.evidence_unavailable = 1
  cell.counts.dispositions.scoring_pending = 1
  cell.counts.distinctLearners = {
    maturedEpisodes: 15,
    operationallyEligible: 13,
    acceptedSubmissions: 12,
    validDelayedScores: 11,
    validColdScores: 0,
    comparablePairs: 0,
    maturedClaims: 15,
    checkedClaims: 11,
    failedClaims: 3,
  }
  return publishLearnReportCell(cell, FULL_DISCLOSURE)
}

describe('Phase D12 live-data comparison handoff governance (unmocked production defaults)', () => {
  test('verifies M1 Closed-Beta production defaults and OWNER_APPROVED_TODAY_BASELINE_PROTOCOL is deeply frozen', () => {
    expect(getFrozenLearnMeasurementProtocol()).toBeNull()
    expect(Object.values(LEARN_MEASUREMENT_CAPABILITIES).every(Boolean)).toBe(true)
    expect(HAS_APPROVED_LEARN_TEACHING_EPOCHS).toBe(true)
    expect(APPROVED_LEARN_TEACHING_EPOCHS).toHaveLength(1)
    expect(LEARN_TEACHING_ADMISSION_CONTROLS.phaseDAdmission).toBe(true)
    expect(LEARN_TEACHING_ADMISSION_CONTROLS.phaseDCanvasAdmission).toBe(true)
    expect(LEARN_TEACHING_OWNER_DEFAULTS.treatmentMeasurementEnrollment).toBe('refuse')

    expect(OWNER_APPROVED_TODAY_BASELINE_PROTOCOL).toEqual({
      ownerDecisionReference: '#362#issuecomment-7386018386',
      protocolDetailReference: '#362#issuecomment-6652407646',
      approvedOn: '2026-12-03',
      flow: 'v2_today',
      enrollmentWindowHours: 336,
      rosterCap: 20,
      captureFloors: {
        distinctEnrolledLearners: 12,
        distinctValidColdScores: 12,
        distinctAcceptedAndScoredApplicationChecks: 10,
      },
      descriptiveReportingFloors: {
        day7ValidPairsDistinctLearners: 8,
        day30ValidPairsDistinctLearners: 6,
        firstNextDelayedAuditDistinctIndependentLearners: 5,
      },
      operationalOnlyNotPowerOrEfficacyCriteria: true,
    })
    expect(Object.isFrozen(OWNER_APPROVED_TODAY_BASELINE_PROTOCOL)).toBe(true)
    expect(Object.isFrozen(OWNER_APPROVED_TODAY_BASELINE_PROTOCOL.captureFloors)).toBe(true)
    expect(Object.isFrozen(OWNER_APPROVED_TODAY_BASELINE_PROTOCOL.descriptiveReportingFloors)).toBe(true)
  })

  test('separates baseline Today operational protocol, unapproved treatment comparison, and unmet activation gate with non-contradictory readiness', () => {
    const todayGainCell = makePublishedGainCell('v2_today')
    const suppressedGainCell = makePublishedGainCell('v2_today', true)
    const falseMasteryCell = makePublishedFalseMasteryCell('v2_today')

    const handoff = buildPhaseDLiveComparisonHandoff({
      flow: 'v2_today',
      baseline: {
        armPin: { arm: 'baseline', epochId: null, epochDigest: null, contractVersion: null },
        manifest: makeManifest('run-today-baseline-valid'),
        cells: [todayGainCell, suppressedGainCell, falseMasteryCell],
      },
      treatment: {
        armPin: makeTreatmentPin(),
        manifest: makeManifest('run-today-treatment-valid'),
        cells: [todayGainCell],
      },
    })

    expect(handoff.version).toBe(LEARN_V2_PHASE_D_COMPARISON_HANDOFF_VERSION)
    expect(handoff.payloadFree).toBe(true)
    expect(handoff.flowPoolingAllowed).toBe(false)
    expect(handoff.flow).toBe('v2_today')
    expect(handoff.serverExitVerificationScope).toBe('synthetic_fixtures_only')

    expect(handoff.liveEvidenceGates).toEqual({
      realBaselineCapture: PHASE_D_LIVE_EVIDENCE_UNVERIFIED_STATUS,
      semanticCorrectness: PHASE_D_LIVE_EVIDENCE_UNVERIFIED_STATUS,
      delayedLearningBenefit: PHASE_D_LIVE_EVIDENCE_UNVERIFIED_STATUS,
      realCaseEquivalence: PHASE_D_LIVE_EVIDENCE_UNVERIFIED_STATUS,
    })
    expect(Object.values(handoff.liveEvidenceGates)).not.toContain('passed')

    expect(handoff.protocolGovernance).toEqual({
      baselineOperationalProtocol: {
        ownerProtocolReference: '#362',
        ownerDecisionReference: '#362#issuecomment-7386018386',
        protocolDetailReference: '#362#issuecomment-6652407646',
        approvedOn: '2026-12-03',
        flow: 'v2_today',
        status: 'approved_operational_protocol_pending_runtime_freeze',
        runtimeProtocolFrozenInCode: false,
        approvedOperationalFloors: OWNER_APPROVED_TODAY_BASELINE_PROTOCOL,
      },
      treatmentComparisonProtocol: {
        ownerDecisionReference: '#644',
        status: 'unapproved_pending_owner_signoff',
        treatmentMeasurementEnrollmentDefault: 'refuse',
        minimumSampleFloors: null,
        comparativeEfficacyCriteriaApproved: false,
      },
      productionActivation: {
        activationGateReference: '#642',
        activationGateMet: false,
        measurementCapabilitiesAllOffInCode: false,
        phaseDDefaultOffInCode: false,
        liveEnrollmentAuthorized: false,
        paidProvidersInvoked: false,
      },
    })

    expect(handoff.reportInputsReady).toBe(true)
    expect(handoff.reportBlockingReasons).toEqual([])
    expect(handoff.governanceBlockingReasons).toEqual([
      'baseline_runtime_protocol_not_frozen',
      'production_activation_gate_unmet',
      'treatment_comparison_floors_unapproved',
    ])
    expect(handoff.blockingReasons).toEqual([
      'baseline_runtime_protocol_not_frozen',
      'production_activation_gate_unmet',
      'treatment_comparison_floors_unapproved',
    ])
    expect(handoff.readyToRunComparison).toBe(false)
    expect(handoff.blockingReasons).not.toContain('owner_protocol_floors_unapproved')
    expect(handoff.governanceBlockingReasons).not.toContain('owner_protocol_floors_unapproved')
    expect(handoff.reportBlockingReasons).not.toContain('owner_protocol_floors_unapproved')

    // Phase C denominators stay completely untouched for gain, suppressed, and false-mastery cells.
    expect(handoff.baseline?.metrics[0]?.denominators).toEqual({
      suppressed: false,
      eligiblePopulation: 14,
      operationallyEligible: 12,
      observedOutcomes: 10,
      missingCount: 3,
      excludedCount: 4,
      pendingCount: 3,
      dispositions: todayGainCell.counts!.dispositions,
    })
    expect(handoff.baseline?.metrics[1]?.denominators).toEqual({
      suppressed: true,
      eligiblePopulation: null,
      operationallyEligible: null,
      observedOutcomes: null,
      missingCount: null,
      excludedCount: null,
      pendingCount: null,
      dispositions: null,
    })
    expect(handoff.baseline?.metrics[2]?.denominators).toEqual({
      suppressed: false,
      eligiblePopulation: 15,
      operationallyEligible: 13,
      observedOutcomes: 11,
      missingCount: 2,
      excludedCount: 1,
      pendingCount: 1,
      dispositions: falseMasteryCell.counts!.dispositions,
    })
  })

  test('keeps v2_canvas explicitly deferred by owner even with valid non-synthetic baseline and treatment bundles', () => {
    const canvasCell = makePublishedGainCell('v2_canvas')
    const handoff = buildPhaseDLiveComparisonHandoff({
      flow: 'v2_canvas',
      baseline: {
        armPin: { arm: 'baseline', epochId: null, epochDigest: null, contractVersion: null },
        manifest: makeManifest('run-canvas-baseline-valid'),
        cells: [canvasCell],
      },
      treatment: {
        armPin: makeTreatmentPin('d12-canvas-epoch-v1'),
        manifest: makeManifest('run-canvas-treatment-valid'),
        cells: [canvasCell],
      },
    })

    expect(handoff.flow).toBe('v2_canvas')
    expect(handoff.baseline?.metrics[0]?.checkSurface).toBe('canvas')
    expect(handoff.protocolGovernance.baselineOperationalProtocol).toEqual({
      ownerProtocolReference: '#362',
      ownerDecisionReference: '#362#issuecomment-7386018386',
      protocolDetailReference: null,
      approvedOn: null,
      flow: 'v2_canvas',
      status: 'deferred_by_owner',
      runtimeProtocolFrozenInCode: false,
      approvedOperationalFloors: null,
    })
    expect(handoff.protocolGovernance.treatmentComparisonProtocol).toEqual({
      ownerDecisionReference: '#644',
      status: 'unapproved_pending_owner_signoff',
      treatmentMeasurementEnrollmentDefault: 'refuse',
      minimumSampleFloors: null,
      comparativeEfficacyCriteriaApproved: false,
    })
    expect(handoff.protocolGovernance.productionActivation).toEqual({
      activationGateReference: '#642',
      activationGateMet: false,
      measurementCapabilitiesAllOffInCode: false,
      phaseDDefaultOffInCode: false,
      liveEnrollmentAuthorized: false,
      paidProvidersInvoked: false,
    })

    expect(handoff.reportInputsReady).toBe(true)
    expect(handoff.reportBlockingReasons).toEqual([])
    expect(handoff.governanceBlockingReasons).toEqual([
      'canvas_flow_deferred_by_owner',
      'production_activation_gate_unmet',
      'treatment_comparison_floors_unapproved',
    ])
    expect(handoff.blockingReasons).toEqual([
      'canvas_flow_deferred_by_owner',
      'production_activation_gate_unmet',
      'treatment_comparison_floors_unapproved',
    ])
    expect(handoff.blockingReasons).not.toContain('baseline_runtime_protocol_not_frozen')
    expect(handoff.blockingReasons).not.toContain('owner_protocol_floors_unapproved')
    expect(handoff.readyToRunComparison).toBe(false)
  })

  test('isolates structural report blockers from governance blockers and computes exact sorted deduplicated union', () => {
    const todayCell = makePublishedGainCell('v2_today')
    const expectedTodayGovernance = [
      'baseline_runtime_protocol_not_frozen',
      'production_activation_gate_unmet',
      'treatment_comparison_floors_unapproved',
    ]

    const missingBoth = buildPhaseDLiveComparisonHandoff({
      flow: 'v2_today',
      baseline: null,
      treatment: null,
    })
    expect(missingBoth.reportInputsReady).toBe(false)
    expect(missingBoth.readyToRunComparison).toBe(false)
    expect(missingBoth.reportBlockingReasons).toEqual([
      'missing_sealed_baseline_report',
      'missing_sealed_treatment_report',
    ])
    expect(missingBoth.governanceBlockingReasons).toEqual(expectedTodayGovernance)
    expect(missingBoth.blockingReasons).toEqual([
      ...missingBoth.reportBlockingReasons,
      ...missingBoth.governanceBlockingReasons,
    ].sort())

    const mismatchedEverything = buildPhaseDLiveComparisonHandoff({
      flow: 'v2_today',
      baseline: {
        armPin: { arm: 'baseline', epochId: null, epochDigest: null, contractVersion: null },
        manifest: makeManifest('run-shared-id', {
          syntheticEvidence: true,
          sourceCoverage: 'unknown',
          codeVersion: 'learn-v2.measurement-report-code.legacy-a',
          protocolVersion: 'protocol.a.v1',
          cohortVersion: 'cohort.a.v1',
        }),
        cells: [],
      },
      treatment: {
        armPin: makeTreatmentPin(),
        manifest: makeManifest('run-shared-id', {
          syntheticEvidence: true,
          sourceCoverage: 'unknown',
          codeVersion: 'learn-v2.measurement-report-code.legacy-b',
          protocolVersion: 'protocol.b.v1',
          cohortVersion: 'cohort.b.v1',
        }),
        cells: [],
      },
    })
    expect(mismatchedEverything.reportInputsReady).toBe(false)
    expect(mismatchedEverything.readyToRunComparison).toBe(false)
    expect(mismatchedEverything.reportBlockingReasons).toEqual([
      'baseline_code_version_unpinned',
      'code_version_mismatch',
      'cohort_version_mismatch',
      'duplicate_baseline_and_treatment_report_run',
      'empty_baseline_report_cells',
      'empty_treatment_report_cells',
      'incomplete_baseline_source_coverage',
      'incomplete_treatment_source_coverage',
      'protocol_version_mismatch',
      'synthetic_report_not_live_evidence',
      'treatment_code_version_unpinned',
    ])
    expect(mismatchedEverything.governanceBlockingReasons).toEqual(expectedTodayGovernance)
    expect(mismatchedEverything.blockingReasons).toEqual([
      ...mismatchedEverything.reportBlockingReasons,
      ...mismatchedEverything.governanceBlockingReasons,
    ].sort())

    // Confirm valid non-synthetic bundles clear all report blockers without clearing governance blockers.
    const validBundles = buildPhaseDLiveComparisonHandoff({
      flow: 'v2_today',
      baseline: {
        armPin: { arm: 'baseline', epochId: null, epochDigest: null, contractVersion: null },
        manifest: makeManifest('run-clean-base'),
        cells: [todayCell],
      },
      treatment: {
        armPin: makeTreatmentPin(),
        manifest: makeManifest('run-clean-treat'),
        cells: [todayCell],
      },
    })
    expect(validBundles.reportInputsReady).toBe(true)
    expect(validBundles.reportBlockingReasons).toEqual([])
    expect(validBundles.governanceBlockingReasons).toEqual(expectedTodayGovernance)
    expect(validBundles.readyToRunComparison).toBe(false)
  })

  test('rejects extra payload keys, wrong arm pins, and cross-flow pooling', () => {
    const todayCell = makePublishedGainCell('v2_today')
    const canvasCell = makePublishedGainCell('v2_canvas')

    expect(() => buildPhaseDLiveComparisonHandoff({
      flow: 'v2_today',
      baseline: null,
      treatment: null,
      learnerProse: 'FORBIDDEN_PAYLOAD',
    } as never)).toThrow()

    expect(() => buildPhaseDLiveComparisonHandoff({
      flow: 'v2_today',
      baseline: {
        armPin: makeTreatmentPin(),
        manifest: makeManifest('run-wrong-pin-base'),
        cells: [todayCell],
      },
      treatment: null,
    })).toThrow('Baseline bundle must carry a baseline arm pin')

    expect(() => buildPhaseDLiveComparisonHandoff({
      flow: 'v2_today',
      baseline: null,
      treatment: {
        armPin: { arm: 'baseline', epochId: null, epochDigest: null, contractVersion: null },
        manifest: makeManifest('run-wrong-pin-treat'),
        cells: [todayCell],
      },
    })).toThrow('Treatment bundle must carry a treatment arm pin')

    expect(() => buildPhaseDLiveComparisonHandoff({
      flow: 'v2_today',
      baseline: {
        armPin: { arm: 'baseline', epochId: null, epochDigest: null, contractVersion: null },
        manifest: makeManifest('run-pool-canvas-in-today'),
        cells: [canvasCell],
      },
      treatment: null,
    })).toThrow('forbids flow pooling')

    expect(() => buildPhaseDLiveComparisonHandoff({
      flow: 'v2_canvas',
      baseline: {
        armPin: { arm: 'baseline', epochId: null, epochDigest: null, contractVersion: null },
        manifest: makeManifest('run-pool-today-in-canvas'),
        cells: [todayCell],
      },
      treatment: null,
    })).toThrow('forbids flow pooling')

    // Rejects today_canvas ({ flow: 'v2_today', checkSurface: 'canvas' }) standalone and mixed with today cells
    const todayCanvasCell = makePublishedGainCell('v2_today', false, 'canvas')
    expect(() => buildPhaseDLiveComparisonHandoff({
      flow: 'v2_today',
      baseline: {
        armPin: { arm: 'baseline', epochId: null, epochDigest: null, contractVersion: null },
        manifest: makeManifest('run-today-canvas-standalone'),
        cells: [todayCanvasCell],
      },
      treatment: null,
    })).toThrow('forbids checkSurface mismatch for v2_today: expected today, received canvas')

    expect(() => buildPhaseDLiveComparisonHandoff({
      flow: 'v2_today',
      baseline: {
        armPin: { arm: 'baseline', epochId: null, epochDigest: null, contractVersion: null },
        manifest: makeManifest('run-today-canvas-mixed'),
        cells: [todayCell, todayCanvasCell],
      },
      treatment: null,
    })).toThrow('forbids checkSurface mismatch for v2_today: expected today, received canvas')

    expect(() => buildPhaseDLiveComparisonHandoff({
      flow: 'v2_today',
      baseline: null,
      treatment: {
        armPin: makeTreatmentPin(),
        manifest: makeManifest('run-today-canvas-treatment'),
        cells: [todayCanvasCell],
      },
    })).toThrow('forbids checkSurface mismatch for v2_today: expected today, received canvas')

    // Rejects invalid { flow: 'v2_canvas', checkSurface: 'today' } population
    const canvasTodayCell = makePublishedGainCell('v2_canvas', false, 'today')
    expect(() => buildPhaseDLiveComparisonHandoff({
      flow: 'v2_canvas',
      baseline: {
        armPin: { arm: 'baseline', epochId: null, epochDigest: null, contractVersion: null },
        manifest: makeManifest('run-canvas-today-invalid'),
        cells: [canvasTodayCell],
      },
      treatment: null,
    })).toThrow('forbids checkSurface mismatch for v2_canvas: expected canvas, received today')

    // Omitting optional checkSurface resolves cleanly to the flow's expected surface
    const implicitTodayCell = partialMeasurementReportCell()
    implicitTodayCell.stratum.flow = 'v2_today'
    delete implicitTodayCell.stratum.checkSurface
    const publishedImplicitToday = publishLearnReportCell(implicitTodayCell, FULL_DISCLOSURE)
    const implicitTodayHandoff = buildPhaseDLiveComparisonHandoff({
      flow: 'v2_today',
      baseline: {
        armPin: { arm: 'baseline', epochId: null, epochDigest: null, contractVersion: null },
        manifest: makeManifest('run-implicit-today-surface'),
        cells: [publishedImplicitToday],
      },
      treatment: null,
    })
    expect(implicitTodayHandoff.baseline?.metrics[0]?.checkSurface).toBe('today')
  })
})

function makeProtocolFixture(flows: Array<'v2_today' | 'v2_canvas'>): LearnMeasurementProtocol {
  const startAt = Date.UTC(2026, 9, 1)
  return learnMeasurementProtocolSchema.parse({
    version: 'learn-v2.measurement-protocol.v1',
    epoch: 'epoch.d12.dynamic-test.v1',
    baselineSha: 'a'.repeat(40),
    cohortVersion: 'cohort.d12.v1',
    schedulingPolicyVersion: 'sched.v1',
    enrollmentStartAt: startAt,
    enrollmentEndAt: startAt + 14 * 86_400_000,
    flows,
    anchorKind: 'enrollment',
    coldWindowMs: 86_400_000,
    disambiguation: 'earlier',
    replacementReasons: ['novel_item_unavailable'],
    windows: [{ horizonDays: 7, dueMinute: 600, openDayOffset: 0, openMinute: 480, closeDayOffset: 2, closeMinute: 1200 }],
    scoringBinding: {
      kind: 'model',
      configurationId: 'd12-dynamic-test-scorer',
      configurationVersion: 'config.v1',
      configurationDigest: `sha256:${'d'.repeat(64)}`,
      requestedModel: 'openrouter/anthropic/claude-d12-scorer',
      routingMode: 'legacy_auto',
      endpoint: null,
      scorerVersion: 'learn-v2.mastery-scorer.v1',
      promptVersion: 'prompt.v1',
      responseSchemaVersion: 'verdict.v1',
      parserVersion: 'parser.v1',
      guardVersion: 'guard.v1',
      thresholdVersion: 'threshold.v1',
      thresholdPercent: 80,
      transitionVersion: 'learn-v2.mastery-transition.v1',
    },
  })
}

async function loadHandoffWithDynamicOverrides(overrides: {
  frozenProtocol?: LearnMeasurementProtocol | null
  capabilities?: Partial<Record<keyof typeof LEARN_MEASUREMENT_CAPABILITIES, boolean>>
  hasApprovedEpochs?: boolean
  approvedEpochsCount?: number
  phaseDAdmission?: boolean
  phaseDCanvasAdmission?: boolean
}) {
  vi.doUnmock('./lib/learnV2MeasurementAssignment')
  vi.doUnmock('../shared/learn-v2-measurement-storage-manifest')
  vi.doUnmock('./lib/learnV2TeachingEpochFlag')
  vi.doUnmock('./lib/learnV2TeachingEpochRegistry')
  vi.resetModules()

  if ('frozenProtocol' in overrides) {
    vi.doMock('./lib/learnV2MeasurementAssignment', async (importOriginal) => {
      const actual = await importOriginal<typeof import('./lib/learnV2MeasurementAssignment')>()
      return {
        ...actual,
        getFrozenLearnMeasurementProtocol: () => overrides.frozenProtocol ?? null,
      }
    })
  }
  if (overrides.capabilities) {
    const capOverrides = overrides.capabilities
    vi.doMock('../shared/learn-v2-measurement-storage-manifest', async (importOriginal) => {
      const actual = await importOriginal<typeof import('../shared/learn-v2-measurement-storage-manifest')>()
      return {
        ...actual,
        LEARN_MEASUREMENT_CAPABILITIES: {
          ...actual.LEARN_MEASUREMENT_CAPABILITIES,
          ...capOverrides,
        },
      }
    })
  }
  if (overrides.hasApprovedEpochs !== undefined) {
    const hasEpochs = overrides.hasApprovedEpochs
    vi.doMock('./lib/learnV2TeachingEpochFlag', async (importOriginal) => {
      const actual = await importOriginal<typeof import('./lib/learnV2TeachingEpochFlag')>()
      return {
        ...actual,
        HAS_APPROVED_LEARN_TEACHING_EPOCHS: hasEpochs,
      }
    })
  }
  if (
    overrides.approvedEpochsCount !== undefined
    || overrides.phaseDAdmission !== undefined
    || overrides.phaseDCanvasAdmission !== undefined
  ) {
    vi.doMock('./lib/learnV2TeachingEpochRegistry', async (importOriginal) => {
      const actual = await importOriginal<typeof import('./lib/learnV2TeachingEpochRegistry')>()
      return {
        ...actual,
        APPROVED_LEARN_TEACHING_EPOCHS: overrides.approvedEpochsCount !== undefined
          ? Array.from({ length: overrides.approvedEpochsCount }, () => ({}) as never)
          : actual.APPROVED_LEARN_TEACHING_EPOCHS,
        LEARN_TEACHING_ADMISSION_CONTROLS: {
          phaseDAdmission: overrides.phaseDAdmission ?? actual.LEARN_TEACHING_ADMISSION_CONTROLS.phaseDAdmission,
          phaseDCanvasAdmission: overrides.phaseDCanvasAdmission ?? actual.LEARN_TEACHING_ADMISSION_CONTROLS.phaseDCanvasAdmission,
        },
      }
    })
  }

  return await import('./lib/learnV2PhaseDComparisonHandoff')
}

describe('Phase D12 live-data comparison handoff dynamic governance branches', () => {
  afterEach(() => {
    vi.doUnmock('./lib/learnV2MeasurementAssignment')
    vi.doUnmock('../shared/learn-v2-measurement-storage-manifest')
    vi.doUnmock('./lib/learnV2TeachingEpochFlag')
    vi.doUnmock('./lib/learnV2TeachingEpochRegistry')
    vi.resetModules()
  })

  test('transitions v2_today to approved_operational_protocol when runtime protocol freezes Today, while keeping treatment and activation fail-closed', async () => {
    const mod = await loadHandoffWithDynamicOverrides({
      frozenProtocol: makeProtocolFixture(['v2_today']),
    })
    const todayCell = makePublishedGainCell('v2_today')

    const handoff = mod.buildPhaseDLiveComparisonHandoff({
      flow: 'v2_today',
      baseline: {
        armPin: { arm: 'baseline', epochId: null, epochDigest: null, contractVersion: null },
        manifest: makeManifest('run-frozen-today-base'),
        cells: [todayCell],
      },
      treatment: {
        armPin: makeTreatmentPin(),
        manifest: makeManifest('run-frozen-today-treat'),
        cells: [todayCell],
      },
    })

    expect(handoff.protocolGovernance.baselineOperationalProtocol).toEqual({
      ownerProtocolReference: '#362',
      ownerDecisionReference: '#362#issuecomment-7386018386',
      protocolDetailReference: '#362#issuecomment-6652407646',
      approvedOn: '2026-12-03',
      flow: 'v2_today',
      status: 'approved_operational_protocol',
      runtimeProtocolFrozenInCode: true,
      approvedOperationalFloors: mod.OWNER_APPROVED_TODAY_BASELINE_PROTOCOL,
    })
    expect(handoff.protocolGovernance.treatmentComparisonProtocol).toEqual({
      ownerDecisionReference: '#644',
      status: 'unapproved_pending_owner_signoff',
      treatmentMeasurementEnrollmentDefault: 'refuse',
      minimumSampleFloors: null,
      comparativeEfficacyCriteriaApproved: false,
    })
    expect(handoff.protocolGovernance.productionActivation).toEqual({
      activationGateReference: '#642',
      activationGateMet: false,
      measurementCapabilitiesAllOffInCode: false,
      phaseDDefaultOffInCode: false,
      liveEnrollmentAuthorized: false,
      paidProvidersInvoked: false,
    })
    expect(handoff.reportInputsReady).toBe(true)
    expect(handoff.reportBlockingReasons).toEqual([])
    expect(handoff.governanceBlockingReasons).toEqual([
      'production_activation_gate_unmet',
      'treatment_comparison_floors_unapproved',
    ])
    expect(handoff.blockingReasons).toEqual([
      'production_activation_gate_unmet',
      'treatment_comparison_floors_unapproved',
    ])
    expect(handoff.blockingReasons).not.toContain('baseline_runtime_protocol_not_frozen')
    expect(handoff.readyToRunComparison).toBe(false)
  })

  test('keeps v2_today pending when frozen protocol excludes v2_today, and keeps v2_canvas deferred_by_owner even when a protocol exists', async () => {
    const canvasOnlyMod = await loadHandoffWithDynamicOverrides({
      frozenProtocol: makeProtocolFixture(['v2_canvas']),
    })
    const todayCell = makePublishedGainCell('v2_today')
    const canvasCell = makePublishedGainCell('v2_canvas')

    const todayHandoff = canvasOnlyMod.buildPhaseDLiveComparisonHandoff({
      flow: 'v2_today',
      baseline: {
        armPin: { arm: 'baseline', epochId: null, epochDigest: null, contractVersion: null },
        manifest: makeManifest('run-today-excluded-base'),
        cells: [todayCell],
      },
      treatment: {
        armPin: makeTreatmentPin(),
        manifest: makeManifest('run-today-excluded-treat'),
        cells: [todayCell],
      },
    })
    expect(todayHandoff.protocolGovernance.baselineOperationalProtocol.status).toBe(
      'approved_operational_protocol_pending_runtime_freeze',
    )
    expect(todayHandoff.protocolGovernance.baselineOperationalProtocol.runtimeProtocolFrozenInCode).toBe(false)
    expect(todayHandoff.governanceBlockingReasons).toEqual([
      'baseline_runtime_protocol_not_frozen',
      'production_activation_gate_unmet',
      'treatment_comparison_floors_unapproved',
    ])
    expect(todayHandoff.readyToRunComparison).toBe(false)

    const canvasHandoff = canvasOnlyMod.buildPhaseDLiveComparisonHandoff({
      flow: 'v2_canvas',
      baseline: {
        armPin: { arm: 'baseline', epochId: null, epochDigest: null, contractVersion: null },
        manifest: makeManifest('run-canvas-deferred-base'),
        cells: [canvasCell],
      },
      treatment: {
        armPin: makeTreatmentPin(),
        manifest: makeManifest('run-canvas-deferred-treat'),
        cells: [canvasCell],
      },
    })
    expect(canvasHandoff.protocolGovernance.baselineOperationalProtocol).toEqual({
      ownerProtocolReference: '#362',
      ownerDecisionReference: '#362#issuecomment-7386018386',
      protocolDetailReference: null,
      approvedOn: null,
      flow: 'v2_canvas',
      status: 'deferred_by_owner',
      runtimeProtocolFrozenInCode: false,
      approvedOperationalFloors: null,
    })
    expect(canvasHandoff.governanceBlockingReasons).toEqual([
      'canvas_flow_deferred_by_owner',
      'production_activation_gate_unmet',
      'treatment_comparison_floors_unapproved',
    ])
    expect(canvasHandoff.readyToRunComparison).toBe(false)

    // Even if a frozen protocol includes both flows, v2_canvas stays strictly deferred_by_owner.
    const bothFlowsMod = await loadHandoffWithDynamicOverrides({
      frozenProtocol: makeProtocolFixture(['v2_today', 'v2_canvas']),
    })
    const bothFlowsCanvas = bothFlowsMod.buildPhaseDLiveComparisonHandoff({
      flow: 'v2_canvas',
      baseline: {
        armPin: { arm: 'baseline', epochId: null, epochDigest: null, contractVersion: null },
        manifest: makeManifest('run-both-canvas-base'),
        cells: [canvasCell],
      },
      treatment: {
        armPin: makeTreatmentPin(),
        manifest: makeManifest('run-both-canvas-treat'),
        cells: [canvasCell],
      },
    })
    expect(bothFlowsCanvas.protocolGovernance.baselineOperationalProtocol.status).toBe('deferred_by_owner')
    expect(bothFlowsCanvas.protocolGovernance.baselineOperationalProtocol.runtimeProtocolFrozenInCode).toBe(false)
    expect(bothFlowsCanvas.protocolGovernance.baselineOperationalProtocol.approvedOperationalFloors).toBeNull()
    expect(bothFlowsCanvas.governanceBlockingReasons).toEqual([
      'canvas_flow_deferred_by_owner',
      'production_activation_gate_unmet',
      'treatment_comparison_floors_unapproved',
    ])
  })

  test('reflects non-off capabilities and Phase D admission controls while keeping activation fail-closed', async () => {
    const todayCell = makePublishedGainCell('v2_today')

    const capOnMod = await loadHandoffWithDynamicOverrides({
      capabilities: {
        enrollment: true,
        delivery: false,
        responses: false,
        scoring: false,
        reports: false,
        todayCanvasChecks: false,
      },
      hasApprovedEpochs: false,
      approvedEpochsCount: 0,
      phaseDAdmission: false,
      phaseDCanvasAdmission: false,
    })
    const capOnHandoff = capOnMod.buildPhaseDLiveComparisonHandoff({
      flow: 'v2_today',
      baseline: {
        armPin: { arm: 'baseline', epochId: null, epochDigest: null, contractVersion: null },
        manifest: makeManifest('run-cap-on-base'),
        cells: [todayCell],
      },
      treatment: {
        armPin: makeTreatmentPin(),
        manifest: makeManifest('run-cap-on-treat'),
        cells: [todayCell],
      },
    })
    expect(capOnHandoff.protocolGovernance.productionActivation).toEqual({
      activationGateReference: '#642',
      activationGateMet: false,
      measurementCapabilitiesAllOffInCode: false,
      phaseDDefaultOffInCode: true,
      liveEnrollmentAuthorized: false,
      paidProvidersInvoked: false,
    })
    expect(capOnHandoff.governanceBlockingReasons).toContain('production_activation_gate_unmet')
    expect(capOnHandoff.readyToRunComparison).toBe(false)

    const phaseDOnMod = await loadHandoffWithDynamicOverrides({
      capabilities: {
        enrollment: false,
        delivery: false,
        responses: false,
        scoring: false,
        reports: false,
        todayCanvasChecks: false,
      },
      hasApprovedEpochs: true,
      approvedEpochsCount: 1,
      phaseDAdmission: true,
    })
    const phaseDOnHandoff = phaseDOnMod.buildPhaseDLiveComparisonHandoff({
      flow: 'v2_today',
      baseline: {
        armPin: { arm: 'baseline', epochId: null, epochDigest: null, contractVersion: null },
        manifest: makeManifest('run-phased-on-base'),
        cells: [todayCell],
      },
      treatment: {
        armPin: makeTreatmentPin(),
        manifest: makeManifest('run-phased-on-treat'),
        cells: [todayCell],
      },
    })
    expect(phaseDOnHandoff.protocolGovernance.productionActivation).toEqual({
      activationGateReference: '#642',
      activationGateMet: false,
      measurementCapabilitiesAllOffInCode: true,
      phaseDDefaultOffInCode: false,
      liveEnrollmentAuthorized: false,
      paidProvidersInvoked: false,
    })
    expect(phaseDOnHandoff.governanceBlockingReasons).toContain('production_activation_gate_unmet')
    expect(phaseDOnHandoff.readyToRunComparison).toBe(false)
  })
})
