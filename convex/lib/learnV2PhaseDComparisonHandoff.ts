import { z } from 'zod'
import {
  FALSE_MASTERY_NEXT_DELAYED_VERSION,
  LEARN_REPORT_PUBLICATION_POLICY_VERSION,
  LEARN_V2_MEASUREMENT_REPORT_CODE_VERSION,
  LEARN_V2_MEASUREMENT_REPORT_QUERY_VERSION,
  LEARN_V2_MEASUREMENT_REPORT_SOURCE_VERSION,
  LEARN_V2_MEASUREMENT_REPORT_VERSION,
  VERIFIED_LEARNING_GAIN_VERSION,
  learnPublishedMeasurementReportSchema,
  learnPublishedReportMetricSchema,
  type LearnPublishedReportMetric,
} from '../../shared/learn-v2-measurement-report'
import { LEARN_MEASUREMENT_CAPABILITIES } from '../../shared/learn-v2-measurement-storage-manifest'
import { learnDigestSchema, learnVersionSchema } from '../../shared/learn-v2-responses'
import { getFrozenLearnMeasurementProtocol } from './learnV2MeasurementAssignment'
import { LEARN_TEACHING_OWNER_DEFAULTS } from './learnV2TeachingEpochContract'
import {
  APPROVED_LEARN_TEACHING_EPOCHS,
  LEARN_TEACHING_ADMISSION_CONTROLS,
} from './learnV2TeachingEpochRegistry'
import { HAS_APPROVED_LEARN_TEACHING_EPOCHS } from './learnV2TeachingEpochFlag'

export const LEARN_V2_PHASE_D_COMPARISON_HANDOFF_VERSION = 'learn-v2.phase-d-comparison-handoff.v1' as const

export const PHASE_D_LIVE_EVIDENCE_UNVERIFIED_STATUS = 'unverified_ready_to_run' as const

export const OWNER_APPROVED_TODAY_BASELINE_PROTOCOL = Object.freeze({
  ownerDecisionReference: '#362#issuecomment-7386018386',
  protocolDetailReference: '#362#issuecomment-6652407646',
  approvedOn: '2026-12-03',
  flow: 'v2_today',
  enrollmentWindowHours: 14 * 24,
  rosterCap: 20,
  captureFloors: Object.freeze({
    distinctEnrolledLearners: 12,
    distinctValidColdScores: 12,
    distinctAcceptedAndScoredApplicationChecks: 10,
  }),
  descriptiveReportingFloors: Object.freeze({
    day7ValidPairsDistinctLearners: 8,
    day30ValidPairsDistinctLearners: 6,
    firstNextDelayedAuditDistinctIndependentLearners: 5,
  }),
  operationalOnlyNotPowerOrEfficacyCriteria: true,
} as const)

export type OwnerApprovedTodayBaselineProtocol = typeof OWNER_APPROVED_TODAY_BASELINE_PROTOCOL

const phaseDFlowSchema = z.enum(['v2_today', 'v2_canvas'])
export type PhaseDComparisonFlow = z.infer<typeof phaseDFlowSchema>

const sealedPublishedReportSchema = learnPublishedMeasurementReportSchema.options[0]
export type PhaseDSealedPublishedReport = z.infer<typeof sealedPublishedReportSchema>

const phaseDBaselineArmPinSchema = z.strictObject({
  arm: z.literal('baseline'),
  epochId: z.null(),
  epochDigest: z.null(),
  contractVersion: z.null(),
})

const phaseDTreatmentArmPinSchema = z.strictObject({
  arm: z.literal('treatment'),
  epochId: learnVersionSchema,
  epochDigest: learnDigestSchema,
  contractVersion: learnVersionSchema,
})

const phaseDArmPinSchema = z.discriminatedUnion('arm', [
  phaseDBaselineArmPinSchema,
  phaseDTreatmentArmPinSchema,
])
export type PhaseDComparisonArmPin = z.infer<typeof phaseDArmPinSchema>

const phaseDReportBundleInputSchema = z.strictObject({
  armPin: phaseDArmPinSchema,
  manifest: sealedPublishedReportSchema,
  cells: z.array(learnPublishedReportMetricSchema).max(64),
})
export type PhaseDReportBundleInput = z.infer<typeof phaseDReportBundleInputSchema>

export const phaseDComparisonHandoffInputSchema = z.strictObject({
  flow: phaseDFlowSchema,
  baseline: phaseDReportBundleInputSchema.nullable(),
  treatment: phaseDReportBundleInputSchema.nullable(),
}).superRefine((value, ctx) => {
  if (value.baseline && value.baseline.armPin.arm !== 'baseline') {
    ctx.addIssue({ code: 'custom', message: 'Baseline bundle must carry a baseline arm pin' })
  }
  if (value.treatment && value.treatment.armPin.arm !== 'treatment') {
    ctx.addIssue({ code: 'custom', message: 'Treatment bundle must carry a treatment arm pin' })
  }
})
export type PhaseDComparisonHandoffInput = z.infer<typeof phaseDComparisonHandoffInputSchema>

export type PhaseDComparisonDenominatorSnapshot = {
  suppressed: boolean
  eligiblePopulation: number | null
  operationallyEligible: number | null
  observedOutcomes: number | null
  missingCount: number | null
  excludedCount: number | null
  pendingCount: number | null
  dispositions: NonNullable<LearnPublishedReportMetric['counts']>['dispositions'] | null
}

export type PhaseDComparisonMetricSlice = {
  metric: LearnPublishedReportMetric['metric']
  horizonDays: LearnPublishedReportMetric['horizonDays']
  weighting: LearnPublishedReportMetric['weighting']
  flow: PhaseDComparisonFlow
  checkSurface: 'today' | 'canvas'
  entryPoint: string
  depth: LearnPublishedReportMetric['stratum']['depth']
  startingBand: LearnPublishedReportMetric['stratum']['startingBand']
  responseKind: LearnPublishedReportMetric['stratum']['responseKind']
  scoringKind: LearnPublishedReportMetric['stratum']['scoringKind']
  configurationDigest: string | null
  status: LearnPublishedReportMetric['status']
  validity: LearnPublishedReportMetric['validity']
  observedValue: number | null
  allEligibleValue: number | null
  missingOutcomeBounds: LearnPublishedReportMetric['missingOutcomeBounds']
  confidenceInterval: LearnPublishedReportMetric['confidenceInterval']
  reasonCodes: string[]
  denominators: PhaseDComparisonDenominatorSnapshot
}

export type PhaseDComparisonArmStratum = {
  armPin: PhaseDComparisonArmPin
  reportRunId: string
  syntheticEvidence: boolean
  query: PhaseDSealedPublishedReport['query']
  provenance: {
    sourceVersion: typeof LEARN_V2_MEASUREMENT_REPORT_SOURCE_VERSION
    queryVersion: typeof LEARN_V2_MEASUREMENT_REPORT_QUERY_VERSION
    codeVersion: string
    publicationPolicyVersion: typeof LEARN_REPORT_PUBLICATION_POLICY_VERSION
    rosterDigest: string
    inputDigest: string
    cutoff: number
    sourceCoverage: PhaseDSealedPublishedReport['provenance']['sourceCoverage']
  }
  metrics: PhaseDComparisonMetricSlice[]
}

export type PhaseDBaselineOperationalProtocolGovernance =
  | {
    ownerProtocolReference: '#362'
    ownerDecisionReference: typeof OWNER_APPROVED_TODAY_BASELINE_PROTOCOL.ownerDecisionReference
    protocolDetailReference: typeof OWNER_APPROVED_TODAY_BASELINE_PROTOCOL.protocolDetailReference
    approvedOn: typeof OWNER_APPROVED_TODAY_BASELINE_PROTOCOL.approvedOn
    flow: 'v2_today'
    status: 'approved_operational_protocol'
    runtimeProtocolFrozenInCode: true
    approvedOperationalFloors: OwnerApprovedTodayBaselineProtocol
  }
  | {
    ownerProtocolReference: '#362'
    ownerDecisionReference: typeof OWNER_APPROVED_TODAY_BASELINE_PROTOCOL.ownerDecisionReference
    protocolDetailReference: typeof OWNER_APPROVED_TODAY_BASELINE_PROTOCOL.protocolDetailReference
    approvedOn: typeof OWNER_APPROVED_TODAY_BASELINE_PROTOCOL.approvedOn
    flow: 'v2_today'
    status: 'approved_operational_protocol_pending_runtime_freeze'
    runtimeProtocolFrozenInCode: false
    approvedOperationalFloors: OwnerApprovedTodayBaselineProtocol
  }
  | {
    ownerProtocolReference: '#362'
    ownerDecisionReference: typeof OWNER_APPROVED_TODAY_BASELINE_PROTOCOL.ownerDecisionReference
    protocolDetailReference: null
    approvedOn: null
    flow: 'v2_canvas'
    status: 'deferred_by_owner'
    runtimeProtocolFrozenInCode: false
    approvedOperationalFloors: null
  }

export type PhaseDTreatmentComparisonProtocolGovernance = {
  ownerDecisionReference: '#644'
  status: 'unapproved_pending_owner_signoff'
  treatmentMeasurementEnrollmentDefault: typeof LEARN_TEACHING_OWNER_DEFAULTS.treatmentMeasurementEnrollment
  minimumSampleFloors: null
  comparativeEfficacyCriteriaApproved: false
}

export type PhaseDProductionActivationGovernance = {
  activationGateReference: '#642'
  activationGateMet: false
  measurementCapabilitiesAllOffInCode: boolean
  phaseDDefaultOffInCode: boolean
  liveEnrollmentAuthorized: false
  paidProvidersInvoked: false
}

export type PhaseDLiveComparisonHandoff = {
  version: typeof LEARN_V2_PHASE_D_COMPARISON_HANDOFF_VERSION
  payloadFree: true
  flowPoolingAllowed: false
  flow: PhaseDComparisonFlow
  pinnedContractVersions: {
    measurementReportVersion: typeof LEARN_V2_MEASUREMENT_REPORT_VERSION
    measurementSourceVersion: typeof LEARN_V2_MEASUREMENT_REPORT_SOURCE_VERSION
    measurementQueryVersion: typeof LEARN_V2_MEASUREMENT_REPORT_QUERY_VERSION
    measurementCodeVersion: typeof LEARN_V2_MEASUREMENT_REPORT_CODE_VERSION
    publicationPolicyVersion: typeof LEARN_REPORT_PUBLICATION_POLICY_VERSION
  }
  baseline: PhaseDComparisonArmStratum | null
  treatment: PhaseDComparisonArmStratum | null
  liveEvidenceGates: {
    realBaselineCapture: typeof PHASE_D_LIVE_EVIDENCE_UNVERIFIED_STATUS
    semanticCorrectness: typeof PHASE_D_LIVE_EVIDENCE_UNVERIFIED_STATUS
    delayedLearningBenefit: typeof PHASE_D_LIVE_EVIDENCE_UNVERIFIED_STATUS
    realCaseEquivalence: typeof PHASE_D_LIVE_EVIDENCE_UNVERIFIED_STATUS
  }
  protocolGovernance: {
    baselineOperationalProtocol: PhaseDBaselineOperationalProtocolGovernance
    treatmentComparisonProtocol: PhaseDTreatmentComparisonProtocolGovernance
    productionActivation: PhaseDProductionActivationGovernance
  }
  serverExitVerificationScope: 'synthetic_fixtures_only'
  reportInputsReady: boolean
  readyToRunComparison: boolean
  reportBlockingReasons: string[]
  governanceBlockingReasons: string[]
  blockingReasons: string[]
}

function projectUntouchedDenominators(cell: LearnPublishedReportMetric): PhaseDComparisonDenominatorSnapshot {
  if (cell.counts === null) {
    return {
      suppressed: true,
      eligiblePopulation: null,
      operationallyEligible: null,
      observedOutcomes: null,
      missingCount: null,
      excludedCount: null,
      pendingCount: null,
      dispositions: null,
    }
  }
  const { counts } = cell
  const isGain = cell.metric === VERIFIED_LEARNING_GAIN_VERSION
  const d = counts.dispositions
  const excludedCount = d.abandoned
    + d.assisted_contaminated
    + d.invalid_item_novelty
    + d.evidence_unavailable
    + d.pin_flow_treatment_mismatch
    + d.access_provider_blocked
    + (counts.scoredEvidenceExcluded ?? 0)
  return {
    suppressed: false,
    eligiblePopulation: isGain ? counts.maturedEpisodes : counts.maturedClaims,
    operationallyEligible: counts.operationallyEligible,
    observedOutcomes: isGain ? counts.comparablePairs : counts.checkedClaims,
    missingCount: d.missing_cold + d.missing_delayed,
    excludedCount,
    pendingCount: d.scoring_pending + d.reconciliation_required,
    dispositions: { ...d },
  }
}

function projectArmStratum(
  flow: PhaseDComparisonFlow,
  bundle: PhaseDReportBundleInput,
): PhaseDComparisonArmStratum {
  const expectedCheckSurface = flow === 'v2_canvas' ? 'canvas' : 'today'
  for (const cell of bundle.cells) {
    if (cell.stratum.flow !== flow) {
      throw new Error(
        `Phase D live-data comparison forbids flow pooling: expected ${flow} cell, received ${cell.stratum.flow}`,
      )
    }
    const resolvedCheckSurface = cell.stratum.checkSurface ?? expectedCheckSurface
    if (resolvedCheckSurface !== expectedCheckSurface) {
      throw new Error(
        `Phase D live-data comparison forbids checkSurface mismatch for ${flow}: expected ${expectedCheckSurface}, received ${resolvedCheckSurface}`,
      )
    }
    if (cell.metric !== VERIFIED_LEARNING_GAIN_VERSION && cell.metric !== FALSE_MASTERY_NEXT_DELAYED_VERSION) {
      throw new Error(`Unsupported Phase C measurement metric: ${String(cell.metric)}`)
    }
  }

  return {
    armPin: bundle.armPin,
    reportRunId: bundle.manifest.reportRunId,
    syntheticEvidence: bundle.manifest.syntheticEvidence === true,
    query: { ...bundle.manifest.query },
    provenance: {
      sourceVersion: bundle.manifest.provenance.sourceVersion,
      queryVersion: bundle.manifest.provenance.queryVersion,
      codeVersion: bundle.manifest.provenance.codeVersion,
      publicationPolicyVersion: bundle.manifest.provenance.publicationPolicyVersion,
      rosterDigest: bundle.manifest.provenance.rosterDigest,
      inputDigest: bundle.manifest.provenance.inputDigest,
      cutoff: bundle.manifest.provenance.cutoff,
      sourceCoverage: bundle.manifest.provenance.sourceCoverage,
    },
    metrics: bundle.cells.map(cell => ({
      metric: cell.metric,
      horizonDays: cell.horizonDays,
      weighting: cell.weighting,
      flow,
      checkSurface: expectedCheckSurface,
      entryPoint: cell.stratum.entryPoint,
      depth: cell.stratum.depth,
      startingBand: cell.stratum.startingBand,
      responseKind: cell.stratum.responseKind,
      scoringKind: cell.stratum.scoringKind,
      configurationDigest: cell.stratum.configurationDigest,
      status: cell.status,
      validity: cell.validity,
      observedValue: cell.observedValue,
      allEligibleValue: cell.allEligibleValue,
      missingOutcomeBounds: cell.missingOutcomeBounds ? { ...cell.missingOutcomeBounds } : null,
      confidenceInterval: cell.confidenceInterval ? { ...cell.confidenceInterval } : null,
      reasonCodes: [...cell.reasonCodes],
      denominators: projectUntouchedDenominators(cell),
    })),
  }
}

/**
 * Builds a payload-free, version-pinned live-data comparison handoff from sealed
 * Phase C aggregate measurement reports.
 *
 * Strictly separates `v2_today` vs `v2_canvas` (rejects pooling) and `baseline`
 * vs pinned `treatment` epochs, preserves every Phase C eligible/missing/excluded
 * denominator untouched, separates baseline Today operational protocol approval
 * (`#362`) from unapproved treatment-comparison criteria (`#644`) and unmet
 * production activation (`#642`), and records real baseline capture, semantic
 * correctness, and delayed benefit as `unverified_ready_to_run` (never passed,
 * zero invented treatment floors, zero live enrollment, zero paid providers).
 */
export function buildPhaseDLiveComparisonHandoff(
  rawInput: PhaseDComparisonHandoffInput,
): PhaseDLiveComparisonHandoff {
  const input = phaseDComparisonHandoffInputSchema.parse(rawInput)
  const baseline = input.baseline ? projectArmStratum(input.flow, input.baseline) : null
  const treatment = input.treatment ? projectArmStratum(input.flow, input.treatment) : null

  const rawReportBlockingReasons: string[] = []
  if (!baseline) rawReportBlockingReasons.push('missing_sealed_baseline_report')
  if (!treatment) rawReportBlockingReasons.push('missing_sealed_treatment_report')
  if (baseline?.syntheticEvidence || treatment?.syntheticEvidence) {
    rawReportBlockingReasons.push('synthetic_report_not_live_evidence')
  }
  if (baseline && baseline.metrics.length === 0) {
    rawReportBlockingReasons.push('empty_baseline_report_cells')
  }
  if (treatment && treatment.metrics.length === 0) {
    rawReportBlockingReasons.push('empty_treatment_report_cells')
  }
  if (baseline && baseline.provenance.sourceCoverage !== 'complete') {
    rawReportBlockingReasons.push('incomplete_baseline_source_coverage')
  }
  if (treatment && treatment.provenance.sourceCoverage !== 'complete') {
    rawReportBlockingReasons.push('incomplete_treatment_source_coverage')
  }
  if (baseline && baseline.provenance.codeVersion !== LEARN_V2_MEASUREMENT_REPORT_CODE_VERSION) {
    rawReportBlockingReasons.push('baseline_code_version_unpinned')
  }
  if (treatment && treatment.provenance.codeVersion !== LEARN_V2_MEASUREMENT_REPORT_CODE_VERSION) {
    rawReportBlockingReasons.push('treatment_code_version_unpinned')
  }
  if (baseline && treatment) {
    if (baseline.reportRunId === treatment.reportRunId) {
      rawReportBlockingReasons.push('duplicate_baseline_and_treatment_report_run')
    }
    if (baseline.query.protocolVersion !== treatment.query.protocolVersion) {
      rawReportBlockingReasons.push('protocol_version_mismatch')
    }
    if (baseline.query.cohortVersion !== treatment.query.cohortVersion) {
      rawReportBlockingReasons.push('cohort_version_mismatch')
    }
    if (baseline.provenance.codeVersion !== treatment.provenance.codeVersion) {
      rawReportBlockingReasons.push('code_version_mismatch')
    }
  }

  const frozenProtocol = getFrozenLearnMeasurementProtocol()
  const runtimeProtocolFrozenInCode = input.flow === 'v2_today'
    && frozenProtocol !== null
    && frozenProtocol.flows.includes('v2_today')

  const baselineOperationalProtocol: PhaseDBaselineOperationalProtocolGovernance = input.flow === 'v2_today'
    ? runtimeProtocolFrozenInCode
      ? {
          ownerProtocolReference: '#362',
          ownerDecisionReference: OWNER_APPROVED_TODAY_BASELINE_PROTOCOL.ownerDecisionReference,
          protocolDetailReference: OWNER_APPROVED_TODAY_BASELINE_PROTOCOL.protocolDetailReference,
          approvedOn: OWNER_APPROVED_TODAY_BASELINE_PROTOCOL.approvedOn,
          flow: 'v2_today',
          status: 'approved_operational_protocol',
          runtimeProtocolFrozenInCode: true,
          approvedOperationalFloors: OWNER_APPROVED_TODAY_BASELINE_PROTOCOL,
        }
      : {
          ownerProtocolReference: '#362',
          ownerDecisionReference: OWNER_APPROVED_TODAY_BASELINE_PROTOCOL.ownerDecisionReference,
          protocolDetailReference: OWNER_APPROVED_TODAY_BASELINE_PROTOCOL.protocolDetailReference,
          approvedOn: OWNER_APPROVED_TODAY_BASELINE_PROTOCOL.approvedOn,
          flow: 'v2_today',
          status: 'approved_operational_protocol_pending_runtime_freeze',
          runtimeProtocolFrozenInCode: false,
          approvedOperationalFloors: OWNER_APPROVED_TODAY_BASELINE_PROTOCOL,
        }
    : {
        ownerProtocolReference: '#362',
        ownerDecisionReference: OWNER_APPROVED_TODAY_BASELINE_PROTOCOL.ownerDecisionReference,
        protocolDetailReference: null,
        approvedOn: null,
        flow: 'v2_canvas',
        status: 'deferred_by_owner',
        runtimeProtocolFrozenInCode: false,
        approvedOperationalFloors: null,
      }

  const rawGovernanceBlockingReasons: string[] = [
    'treatment_comparison_floors_unapproved',
    'production_activation_gate_unmet',
  ]
  if (input.flow === 'v2_canvas') {
    rawGovernanceBlockingReasons.push('canvas_flow_deferred_by_owner')
  }
  else if (!runtimeProtocolFrozenInCode) {
    rawGovernanceBlockingReasons.push('baseline_runtime_protocol_not_frozen')
  }

  const reportBlockingReasons = [...new Set(rawReportBlockingReasons)].sort()
  const governanceBlockingReasons = [...new Set(rawGovernanceBlockingReasons)].sort()
  const blockingReasons = [...new Set([
    ...reportBlockingReasons,
    ...governanceBlockingReasons,
  ])].sort()

  const measurementCapabilitiesAllOffInCode = Object.values(LEARN_MEASUREMENT_CAPABILITIES)
    .every(enabled => enabled === false)

  const phaseDDefaultOffInCode = !HAS_APPROVED_LEARN_TEACHING_EPOCHS
    && APPROVED_LEARN_TEACHING_EPOCHS.length === 0
    && LEARN_TEACHING_ADMISSION_CONTROLS.phaseDAdmission === false
    && LEARN_TEACHING_ADMISSION_CONTROLS.phaseDCanvasAdmission === false

  return {
    version: LEARN_V2_PHASE_D_COMPARISON_HANDOFF_VERSION,
    payloadFree: true,
    flowPoolingAllowed: false,
    flow: input.flow,
    pinnedContractVersions: {
      measurementReportVersion: LEARN_V2_MEASUREMENT_REPORT_VERSION,
      measurementSourceVersion: LEARN_V2_MEASUREMENT_REPORT_SOURCE_VERSION,
      measurementQueryVersion: LEARN_V2_MEASUREMENT_REPORT_QUERY_VERSION,
      measurementCodeVersion: LEARN_V2_MEASUREMENT_REPORT_CODE_VERSION,
      publicationPolicyVersion: LEARN_REPORT_PUBLICATION_POLICY_VERSION,
    },
    baseline,
    treatment,
    liveEvidenceGates: {
      realBaselineCapture: PHASE_D_LIVE_EVIDENCE_UNVERIFIED_STATUS,
      semanticCorrectness: PHASE_D_LIVE_EVIDENCE_UNVERIFIED_STATUS,
      delayedLearningBenefit: PHASE_D_LIVE_EVIDENCE_UNVERIFIED_STATUS,
      realCaseEquivalence: PHASE_D_LIVE_EVIDENCE_UNVERIFIED_STATUS,
    },
    protocolGovernance: {
      baselineOperationalProtocol,
      treatmentComparisonProtocol: {
        ownerDecisionReference: '#644',
        status: 'unapproved_pending_owner_signoff',
        treatmentMeasurementEnrollmentDefault: LEARN_TEACHING_OWNER_DEFAULTS.treatmentMeasurementEnrollment,
        minimumSampleFloors: null,
        comparativeEfficacyCriteriaApproved: false,
      },
      productionActivation: {
        activationGateReference: '#642',
        activationGateMet: false,
        measurementCapabilitiesAllOffInCode,
        phaseDDefaultOffInCode,
        liveEnrollmentAuthorized: false,
        paidProvidersInvoked: false,
      },
    },
    serverExitVerificationScope: 'synthetic_fixtures_only',
    reportInputsReady: reportBlockingReasons.length === 0,
    readyToRunComparison: blockingReasons.length === 0,
    reportBlockingReasons,
    governanceBlockingReasons,
    blockingReasons,
  }
}
