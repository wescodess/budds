import {
  LEARN_RICH_CONTENT_VERSION,
  type LearnRichContentBody,
} from '../../shared/learn-rich-content'
import {
  LEARN_V2_PUBLIC_TEACHING_UNAVAILABLE_REASONS,
  sha256LearnDigest,
  type LearnV2PublicTeachingUnavailableReason,
} from '../../shared/learn-v2-learner-brief'
import {
  LEARN_V2_FORMATIVE_PRACTICE_VERSION,
  type LearnSessionStageDeliveryState,
} from '../../shared/learn-v2-formative'
import {
  LEARN_V2_ENTAILMENT_VERIFIER_VERSION,
  LEARN_V2_MASTERY_LOOP_BLOCKS,
  LEARN_V2_PROSE_COVERAGE_VERSION,
  LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION,
  LEARN_V2_SESSION_CONTENT_VERSION,
  LEARN_V2_SURFACE_REGISTRY,
  canonicalLearnV2SurfaceText,
  computeSurfaceManifestDigest,
  validateLearnV2SessionContentCandidate,
  validateLearnV2TeachingCandidateV2,
  type LearnV2PublicationVerificationEnvelope,
  type LearnV2SessionContentCandidate,
  type LearnV2TeachingCandidateV2,
  type LearnV2TeachingSurfaceV2,
} from '../../shared/learn-v2-session-content'
import {
  buildUnavailableTeachingProjection,
  projectLearnTeachingForPlayer,
  projectLegacyBaselineForPlayer,
  type LearnCanvasTeachingProjection,
  type LearnTodayTeachingProjection,
} from '../../shared/learn-v2-teaching-api'
import type { LearnV2AssessmentContract } from '../../shared/learn-v2-blueprint'
import type { Id } from '../../convex/_generated/dataModel'

export const FIXTURE_IDS = {
  learningVoidId: 'void_d3_fixture_01' as Id<'learningVoids'>,
  blueprintRevisionId: 'bprev_d3_fixture_01' as Id<'learnBlueprintRevisions'>,
  studyPlanRevisionId: 'planrev_d3_fixture_01' as Id<'studyPlanRevisions'>,
  studySessionId: 'sess_d3_fixture_01' as Id<'studySessions'>,
  sessionContentId: 'content_d3_fixture_01' as Id<'sessionContent'>,
  legacyContentId: 'content_v1_fixture_01' as Id<'sessionContent'>,
  primaryObjectiveId: 'obj_primary_01' as Id<'learnObjectives'>,
  retrievalObjectiveId: 'obj_prior_01' as Id<'learnObjectives'>,
  priorExposureId: 'exp_prior_01' as Id<'learnAssessmentExposures'>,
  primarySourceId: 'src_primary_01' as Id<'learnSourceSnapshots'>,
  primaryExcerptId: 'exc_primary_01' as Id<'learnSourceExcerpts'>,
  retrievalSourceId: 'src_retrieval_01' as Id<'learnSourceSnapshots'>,
  retrievalExcerptId: 'exc_retrieval_01' as Id<'learnSourceExcerpts'>,
  fetchedT1SourceId: 'src_t1_fetched_01',
  threadId: 'thread_canvas_d3_01' as Id<'learningThreads'>,
  activityId: 'act_canvas_d3_01',
  retrievalSlotId: 'slot_retrieval_01' as Id<'learnResponseSlots'>,
  retrievalSubmissionId: 'sub_retrieval_01' as Id<'learnResponses'>,
  predictionSlotId: 'slot_prediction_01' as Id<'learnResponseSlots'>,
  predictionSubmissionId: 'sub_prediction_01' as Id<'learnResponses'>,
  practiceSlotId: 'slot_practice_01' as Id<'learnResponseSlots'>,
  practiceSubmissionId: 'sub_practice_01' as Id<'learnResponses'>,
  applicationSubmissionId: 'sub_application_01' as Id<'learnResponses'>,
  teachBackSlotId: 'slot_teach_back_01' as Id<'learnResponseSlots'>,
  teachBackSubmissionId: 'sub_teach_back_01' as Id<'learnResponses'>,
  priorAttemptId: 'att_failed_01' as Id<'masteryAttempts'>,
} as const

export const FIXTURE_ASSESSMENT_RUBRIC: LearnV2AssessmentContract = {
  version: 'learn-v2.assessment.v1',
  kind: 'bounded_rubric',
  responseFormat: 'short_text',
  instructions: 'Apply the conservation invariant to the new system and justify each step.',
  passingScorePercent: 80,
  criteria: [
    { key: 'invariant', description: 'Identifies the conserved quantity under closed boundaries.', weightPercent: 50 },
    { key: 'application', description: 'Computes the final state correctly for the unseen case.', weightPercent: 50 },
  ],
}

export const FIXTURE_OBJECTIVE_METADATA = {
  objectiveId: FIXTURE_IDS.primaryObjectiveId,
  title: 'Apply conservation of momentum in isolated collisions',
  capability: 'Predict post-collision velocity in one-dimensional isolated collisions using total momentum conservation.',
} as const

export const FIXTURE_SCHEDULE_METADATA = {
  nextReviewAt: 1_800_604_800_000,
  reviewState: 'scheduled' as const,
}

function makeRichSurface(input: {
  surfaceId: string
  role: LearnV2TeachingSurfaceV2['role']
  targetObjectiveId: string
  caseRole?: LearnV2TeachingSurfaceV2['caseRole']
  caseAlias: string | null
  provenanceTier?: LearnV2TeachingSurfaceV2['provenanceTier']
  t1Attribution?: LearnV2TeachingSurfaceV2['t1Attribution']
  body: LearnRichContentBody
  rangeKind?: 'assertion' | 'nonfactual_instruction' | 'hypothetical_given'
  claimOrders: number[]
  comparisonGuide?: LearnV2TeachingSurfaceV2['comparisonGuide']
  fadedPractice?: LearnV2TeachingSurfaceV2['fadedPractice']
}): LearnV2TeachingSurfaceV2 {
  const descriptor = LEARN_V2_SURFACE_REGISTRY[input.role]
  const provenanceTier = input.provenanceTier ?? 'T0_accepted_evidence'
  const provenanceLabel = provenanceTier === 'T0_accepted_evidence'
    ? 'source_checked'
    : provenanceTier === 'T1_fetched_attributed'
      ? 'fetched_attributed'
      : 'not_source_checked'
  const canonicalText = canonicalLearnV2SurfaceText(input.body, input.comparisonGuide ?? null)
  const rangeKind = input.rangeKind ?? (input.claimOrders.length > 0 ? 'assertion' : 'nonfactual_instruction')
  return {
    surfaceId: input.surfaceId,
    role: input.role,
    path: descriptor.path,
    targetObjectiveId: input.targetObjectiveId,
    evidenceGroup: descriptor.evidenceGroup,
    caseRole: input.caseRole ?? descriptor.caseRole,
    caseAlias: input.caseAlias,
    releaseBoundary: descriptor.releaseBoundary,
    provenanceTier,
    provenanceLabel,
    t1Attribution: input.t1Attribution ?? null,
    body: input.body,
    canonicalText,
    canonicalTextDigest: sha256LearnDigest(canonicalText),
    ranges: [
      {
        startCodeUnit: 0,
        endCodeUnit: canonicalText.length,
        kind: rangeKind,
        claimOrders: rangeKind === 'assertion' ? [...input.claimOrders] : [],
      },
    ],
    claimOrders: [...input.claimOrders],
    comparisonGuide: input.comparisonGuide ?? null,
    fadedPractice: input.fadedPractice ?? null,
  }
}

export function createRichT0TeachingCandidateV2(options: {
  purpose?: LearnV2TeachingCandidateV2['purpose']
  includeRetrieval?: boolean
  retrievalMode?: 'selected' | 'no_prior_teaching' | 'unknown'
} = {}): LearnV2TeachingCandidateV2 {
  const purpose = options.purpose ?? 'continuing_lesson'
  const retrievalMode = options.retrievalMode ?? (options.includeRetrieval === false ? 'no_prior_teaching' : 'selected')
  const isRemediation = purpose === 'remediation'

  const claims: LearnV2TeachingCandidateV2['claims'] = [
    {
      order: 0,
      claim: 'Total linear momentum remains constant in a closed system with zero net external force.',
      provenanceTier: 'T0_accepted_evidence',
      evidenceGroup: 'primary',
      targetObjectiveId: FIXTURE_IDS.primaryObjectiveId,
      supportSourceSnapshotIds: [FIXTURE_IDS.primarySourceId],
      t1Attribution: null,
    },
    {
      order: 1,
      claim: 'In an inelastic collision, colliding objects move together with shared final velocity v_f = (m1*v1 + m2*v2) / (m1 + m2).',
      provenanceTier: 'T0_accepted_evidence',
      evidenceGroup: 'primary',
      targetObjectiveId: FIXTURE_IDS.primaryObjectiveId,
      supportSourceSnapshotIds: [FIXTURE_IDS.primarySourceId],
      t1Attribution: null,
    },
    {
      order: 2,
      claim: 'Checking the final velocity unit (m/s) and sign confirms direction conservation after dividing total momentum by total mass.',
      provenanceTier: 'T0_accepted_evidence',
      evidenceGroup: 'primary',
      targetObjectiveId: FIXTURE_IDS.primaryObjectiveId,
      supportSourceSnapshotIds: [FIXTURE_IDS.primarySourceId],
      t1Attribution: null,
    },
  ]

  if (retrievalMode === 'selected') {
    claims.push({
      order: 3,
      claim: 'Impulse equals net force multiplied by contact duration and equals the change in momentum.',
      provenanceTier: 'T0_accepted_evidence',
      evidenceGroup: 'retrieval',
      targetObjectiveId: FIXTURE_IDS.retrievalObjectiveId,
      supportSourceSnapshotIds: [FIXTURE_IDS.retrievalSourceId],
      t1Attribution: null,
    })
  }

  const finalStepSummary = 'Divide combined momentum 12 kg*m/s by combined mass 6 kg to obtain 2 m/s.'

  const surfaces: LearnV2TeachingSurfaceV2[] = []
  if (retrievalMode === 'selected') {
    surfaces.push(
      makeRichSurface({
        surfaceId: 'surf_retrieval_prompt',
        role: 'retrieval_prompt',
        targetObjectiveId: FIXTURE_IDS.retrievalObjectiveId,
        caseAlias: null,
        body: {
          version: LEARN_RICH_CONTENT_VERSION,
          segments: [{ kind: 'markdown', source: 'Recall how impulse relates force and momentum change before starting today.', claimOrders: [] }],
        },
        rangeKind: 'nonfactual_instruction',
        claimOrders: [],
      }),
      makeRichSurface({
        surfaceId: 'surf_retrieval_guide',
        role: 'retrieval_guide',
        targetObjectiveId: FIXTURE_IDS.retrievalObjectiveId,
        caseAlias: null,
        body: {
          version: LEARN_RICH_CONTENT_VERSION,
          segments: [{ kind: 'markdown', source: 'Impulse equals net force times contact duration and equals the change in momentum.', claimOrders: [3] }],
        },
        claimOrders: [3],
        comparisonGuide: {
          feedbackMode: 'reference_comparison',
          evaluationStatus: 'not_evaluated',
          essentialPoints: ['State that impulse equals force times time interval and equals change in momentum.'],
        },
      }),
    )
  }

  surfaces.push(
    makeRichSurface({
      surfaceId: 'surf_prediction_prompt',
      role: 'prediction_prompt',
      targetObjectiveId: FIXTURE_IDS.primaryObjectiveId,
      caseAlias: null,
      body: {
        version: LEARN_RICH_CONTENT_VERSION,
        segments: [{ kind: 'markdown', source: 'Predict what happens to total momentum when two carts lock together on a frictionless track.', claimOrders: [] }],
      },
      rangeKind: 'nonfactual_instruction',
      claimOrders: [],
    }),
    makeRichSurface({
      surfaceId: 'surf_prediction_guide',
      role: 'prediction_guide',
      targetObjectiveId: FIXTURE_IDS.primaryObjectiveId,
      caseAlias: null,
      body: {
        version: LEARN_RICH_CONTENT_VERSION,
        segments: [{ kind: 'markdown', source: 'Total linear momentum stays constant because no net external force acts on the closed two-cart system.', claimOrders: [0] }],
      },
      claimOrders: [0],
      comparisonGuide: {
        feedbackMode: 'reference_comparison',
        evaluationStatus: 'not_evaluated',
        essentialPoints: ['Total momentum before equals total momentum after when net external force is zero.'],
      },
    }),
    makeRichSurface({
      surfaceId: 'surf_explanation_body',
      role: 'explanation_body',
      targetObjectiveId: FIXTURE_IDS.primaryObjectiveId,
      caseAlias: null,
      body: {
        version: LEARN_RICH_CONTENT_VERSION,
        segments: [
          {
            kind: 'markdown',
            source: '### Momentum Conservation\n\nTotal linear momentum remains constant in a closed system with zero net external force. In an inelastic collision, the combined mass moves at shared velocity `v_f = (m1*v1 + m2*v2) / (m1 + m2)`.',
            claimOrders: [0, 1],
          },
          {
            kind: 'mermaid',
            source: 'flowchart LR\n  Initial[Initial Momentum p1 + p2] --> Collision[Isolated Collision]\n  Collision --> Final[Final Momentum total_m * v_f]',
            description: 'Diagram showing initial total momentum p1 plus p2 flowing through an isolated collision to equal final combined momentum total_m times shared final velocity v_f.',
            claimOrders: [0, 1],
          },
        ],
      },
      claimOrders: [0, 1],
    }),
    makeRichSurface({
      surfaceId: 'surf_worked_example_body',
      role: 'worked_example_body',
      targetObjectiveId: FIXTURE_IDS.primaryObjectiveId,
      caseRole: isRemediation ? 'remediation_replacement' : 'worked_example_a',
      caseAlias: isRemediation ? 'case_remediation_airtrack_a' : 'case_carts_a',
      body: {
        version: LEARN_RICH_CONTENT_VERSION,
        segments: [{
          kind: 'markdown',
          source: '1. Compute initial momentum for a 2 kg glider at 3 m/s striking a stationary 1 kg glider: `p_i = 6 kg*m/s`.\n2. Divide by combined mass 3 kg to get shared final velocity `2 m/s`.',
          claimOrders: [1],
        }],
      },
      claimOrders: [1],
    }),
    makeRichSurface({
      surfaceId: 'surf_practice_prompt',
      role: 'practice_prompt',
      targetObjectiveId: FIXTURE_IDS.primaryObjectiveId,
      caseRole: isRemediation ? 'remediation_replacement' : 'faded_practice_p',
      caseAlias: isRemediation ? 'case_remediation_sled_p' : 'case_pucks_p',
      body: {
        version: LEARN_RICH_CONTENT_VERSION,
        segments: [{
          kind: 'markdown',
          source: 'Step 1 (supplied): A 4 kg puck at 3 m/s hits a stationary 2 kg puck, giving initial momentum `12 kg*m/s`.\nStep 2 (your turn): Complete the final velocity calculation.',
          claimOrders: [1],
        }],
      },
      claimOrders: [1],
      fadedPractice: {
        totalSteps: 2,
        suppliedStepCount: 1,
        omittedStepIndexes: [1],
        finalStepSummary,
      },
    }),
    makeRichSurface({
      surfaceId: 'surf_practice_guide',
      role: 'practice_guide',
      targetObjectiveId: FIXTURE_IDS.primaryObjectiveId,
      caseRole: isRemediation ? 'remediation_replacement' : 'faded_practice_p',
      caseAlias: isRemediation ? 'case_remediation_sled_p' : 'case_pucks_p',
      body: {
        version: LEARN_RICH_CONTENT_VERSION,
        segments: [{
          kind: 'markdown',
          source: `${finalStepSummary} Checking the unit (m/s) and positive sign confirms direction conservation.`,
          claimOrders: [1, 2],
        }],
      },
      claimOrders: [1, 2],
      comparisonGuide: {
        feedbackMode: 'reference_comparison',
        evaluationStatus: 'not_evaluated',
        essentialPoints: [
          'Add masses to obtain 6 kg.',
          'Divide 12 kg*m/s by 6 kg to get 2 m/s.',
        ],
      },
      fadedPractice: {
        totalSteps: 2,
        suppliedStepCount: 1,
        omittedStepIndexes: [1],
        finalStepSummary,
      },
    }),
    makeRichSurface({
      surfaceId: 'surf_independent_application_prompt',
      role: 'independent_application_prompt',
      targetObjectiveId: FIXTURE_IDS.primaryObjectiveId,
      caseRole: isRemediation ? 'remediation_replacement' : 'independent_application_b',
      caseAlias: isRemediation ? 'case_remediation_boat_b' : 'case_railcar_b',
      body: {
        version: LEARN_RICH_CONTENT_VERSION,
        segments: [{
          kind: 'markdown',
          source: 'A 5 kg railcar moving at 4 m/s couples with a stationary 3 kg railcar on a level frictionless track. Determine their shared velocity and state which quantity is conserved.',
          claimOrders: [0],
        }],
      },
      claimOrders: [0],
    }),
    makeRichSurface({
      surfaceId: 'surf_teach_back_prompt',
      role: 'teach_back_prompt',
      targetObjectiveId: FIXTURE_IDS.primaryObjectiveId,
      caseAlias: null,
      body: {
        version: LEARN_RICH_CONTENT_VERSION,
        segments: [{ kind: 'markdown', source: 'In your own words, teach back why momentum conservation holds and how you verify the final velocity unit.', claimOrders: [] }],
      },
      rangeKind: 'nonfactual_instruction',
      claimOrders: [],
    }),
    makeRichSurface({
      surfaceId: 'surf_teach_back_guide',
      role: 'teach_back_guide',
      targetObjectiveId: FIXTURE_IDS.primaryObjectiveId,
      caseAlias: null,
      body: {
        version: LEARN_RICH_CONTENT_VERSION,
        segments: [{ kind: 'markdown', source: 'Confirm zero net external force justifies momentum conservation, and check final velocity units (m/s) and sign after dividing by combined mass.', claimOrders: [0, 2] }],
      },
      claimOrders: [0, 2],
      comparisonGuide: {
        feedbackMode: 'reference_comparison',
        evaluationStatus: 'not_evaluated',
        essentialPoints: [
          'Explain the zero net external force condition.',
          'Verify final velocity units (m/s) and sign.',
        ],
      },
    }),
  )

  const retrievalState: LearnV2TeachingCandidateV2['retrievalState'] = retrievalMode === 'selected'
    ? {
        status: 'selected',
        targetObjectiveId: FIXTURE_IDS.retrievalObjectiveId,
        priorDeliveryExposureId: FIXTURE_IDS.priorExposureId,
      }
    : retrievalMode === 'no_prior_teaching'
      ? {
          status: 'not_applicable_no_prior_teaching',
          briefMarker: 'no_prior_target',
        }
      : { status: 'retrieval_target_unknown' }

  const raw: LearnV2TeachingCandidateV2 = {
    version: LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION,
    proseCoverageVersion: LEARN_V2_PROSE_COVERAGE_VERSION,
    richContentVersion: LEARN_RICH_CONTENT_VERSION,
    generatorVersion: 'learn-v2.session-generator.v2',
    purpose,
    workload: 'standard',
    primaryObjectiveId: FIXTURE_IDS.primaryObjectiveId,
    retrievalState,
    teachingAvailability: 't0_backed',
    assessmentEligibility: 'eligible_t0',
    assessmentRubric: FIXTURE_ASSESSMENT_RUBRIC,
    surfaces,
    claims,
    remediationManifest: isRemediation
      ? {
          basisAttemptId: FIXTURE_IDS.priorAttemptId,
          repairStrategy: 'trace_steps',
          failedCaseAlias: 'case_prior_failed_z',
          changedSurfaceRoles: ['worked_example_body', 'practice_prompt', 'practice_guide', 'independent_application_prompt'],
          changedClaimOrders: [1, 2],
          changeSummary: 'Replaced all instructional cases and emphasized explicit unit/sign step verification.',
        }
      : null,
    surfaceManifestDigest: computeSurfaceManifestDigest(surfaces),
  }

  return validateLearnV2TeachingCandidateV2(raw, {
    primaryObjectiveId: FIXTURE_IDS.primaryObjectiveId,
    acceptedPrimarySourceSnapshotIds: [FIXTURE_IDS.primarySourceId],
    acceptedRetrievalSourceSnapshotIds: retrievalMode === 'selected' ? [FIXTURE_IDS.retrievalSourceId] : [],
    retrievalTargetObjectiveId: retrievalMode === 'selected' ? FIXTURE_IDS.retrievalObjectiveId : null,
    failedCaseAlias: isRemediation ? 'case_prior_failed_z' : null,
  })
}

export function createTeachingOnlyLowerTierCandidateV2(): LearnV2TeachingCandidateV2 {
  const t1Attribution = {
    fetchedSourceId: FIXTURE_IDS.fetchedT1SourceId,
    fetchedRevision: 2,
    canonicalLocator: 'https://physics.example.org/momentum-notes',
    contentDigest: sha256LearnDigest('fetched-t1-momentum-notes-v2'),
    attributionLabel: 'Open Physics Notes (fetched, not user-accepted)',
  }
  const claims: LearnV2TeachingCandidateV2['claims'] = [
    {
      order: 0,
      claim: 'Open Physics Notes summarizes momentum as mass multiplied by velocity.',
      provenanceTier: 'T1_fetched_attributed',
      evidenceGroup: 'primary',
      targetObjectiveId: FIXTURE_IDS.primaryObjectiveId,
      supportSourceSnapshotIds: [],
      t1Attribution,
    },
    {
      order: 1,
      claim: 'An illustrative analogy compares momentum transfer to billiard balls colliding on a smooth table.',
      provenanceTier: 'T2_illustrative_synthesis',
      evidenceGroup: 'primary',
      targetObjectiveId: FIXTURE_IDS.primaryObjectiveId,
      supportSourceSnapshotIds: [],
      t1Attribution: null,
    },
  ]

  const surfaces: LearnV2TeachingSurfaceV2[] = [
    makeRichSurface({
      surfaceId: 'surf_t1_explanation',
      role: 'explanation_body',
      targetObjectiveId: FIXTURE_IDS.primaryObjectiveId,
      caseAlias: null,
      provenanceTier: 'T1_fetched_attributed',
      t1Attribution,
      body: {
        version: LEARN_RICH_CONTENT_VERSION,
        segments: [{
          kind: 'markdown',
          source: 'Open Physics Notes summarizes momentum as mass multiplied by velocity (see [reference](https://physics.example.org/momentum-notes)).',
          claimOrders: [0],
        }],
      },
      claimOrders: [0],
    }),
    makeRichSurface({
      surfaceId: 'surf_t2_worked_analogy',
      role: 'worked_example_body',
      targetObjectiveId: FIXTURE_IDS.primaryObjectiveId,
      caseAlias: 'case_billiard_analogy_a',
      provenanceTier: 'T2_illustrative_synthesis',
      body: {
        version: LEARN_RICH_CONTENT_VERSION,
        segments: [{
          kind: 'markdown',
          source: 'Illustrative analogy (not source-checked): imagine billiard balls colliding on a smooth table to visualize momentum transfer.',
          claimOrders: [1],
        }],
      },
      claimOrders: [1],
    }),
  ]

  const raw: LearnV2TeachingCandidateV2 = {
    version: LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION,
    proseCoverageVersion: LEARN_V2_PROSE_COVERAGE_VERSION,
    richContentVersion: LEARN_RICH_CONTENT_VERSION,
    generatorVersion: 'learn-v2.session-generator.v2',
    purpose: 'first_lesson',
    workload: 'standard',
    primaryObjectiveId: FIXTURE_IDS.primaryObjectiveId,
    retrievalState: {
      status: 'not_applicable_no_prior_teaching',
      briefMarker: 'no_prior_target',
    },
    teachingAvailability: 'teaching_only_t1_t2',
    assessmentEligibility: 'ineligible_no_t0',
    assessmentRubric: null,
    surfaces,
    claims,
    remediationManifest: null,
    surfaceManifestDigest: computeSurfaceManifestDigest(surfaces),
  }

  return validateLearnV2TeachingCandidateV2(raw, {
    primaryObjectiveId: FIXTURE_IDS.primaryObjectiveId,
    acceptedPrimarySourceSnapshotIds: [],
    fetchedT1SourceIds: [FIXTURE_IDS.fetchedT1SourceId],
    allowTeachingOnlyLowerTiers: true,
  })
}

export function createPassingVerificationEnvelope(
  candidate: LearnV2TeachingCandidateV2,
  options: {
    verifierRequestDigest: string
    evidence: ReadonlyMap<string, { sourceExcerptId: string, excerptDigest: string }>
    verifiedAt?: number
  },
): LearnV2PublicationVerificationEnvelope {
  const entailmentDecisions: LearnV2PublicationVerificationEnvelope['entailmentDecisions'] = []
  for (const claim of candidate.claims) {
    if (claim.provenanceTier !== 'T0_accepted_evidence') continue
    for (const sourceSnapshotId of claim.supportSourceSnapshotIds) {
      const ev = options.evidence.get(sourceSnapshotId)!
      entailmentDecisions.push({
        claimOrder: claim.order,
        sourceSnapshotId,
        sourceExcerptId: ev.sourceExcerptId,
        excerptDigest: ev.excerptDigest,
        decision: 'entailed',
        verifierVersion: LEARN_V2_ENTAILMENT_VERIFIER_VERSION,
        confidence: 0.94,
      })
    }
  }
  return {
    version: LEARN_V2_PROSE_COVERAGE_VERSION,
    verifierModel: 'openrouter/anthropic/claude-verifier-pinned',
    verifierResponseId: 'verif_resp_01',
    verifierRequestDigest: options.verifierRequestDigest,
    verifiedAt: options.verifiedAt ?? 1_800_000_000_000,
    surfaceManifestDigest: candidate.surfaceManifestDigest,
    entailmentDecisions,
    surfaceVerdicts: candidate.surfaces.map(surface => ({
      surfaceId: surface.surfaceId,
      role: surface.role,
      canonicalTextDigest: surface.canonicalTextDigest,
      decision: 'pass',
      tierPolicyCompliant: true,
      verifierVersion: LEARN_V2_PROSE_COVERAGE_VERSION,
      confidence: 0.92,
      reasonCodes: [],
    })),
    retrievalTargetVerdict: candidate.retrievalState.status === 'selected'
      ? { decision: 'pass', targetObjectiveId: candidate.retrievalState.targetObjectiveId, confidence: 0.95 }
      : null,
    remediationChangeVerdict: candidate.purpose === 'remediation' && candidate.remediationManifest
      ? { decision: 'pass', basisAttemptId: candidate.remediationManifest.basisAttemptId, confidence: 0.91 }
      : null,
  }
}

export function createLegacyBaselineCandidateV1(): LearnV2SessionContentCandidate {
  const raw: LearnV2SessionContentCandidate = {
    version: LEARN_V2_SESSION_CONTENT_VERSION,
    generatorVersion: 'learn-v2.session-generator.v1',
    assessmentRubric: FIXTURE_ASSESSMENT_RUBRIC,
    blocks: LEARN_V2_MASTERY_LOOP_BLOCKS.map((kind, order) => ({
      order,
      kind,
      content: `Baseline v1 ${kind} plain-text teaching content grounded in accepted source.`,
      claimOrders: [0],
    })),
    claims: [
      {
        order: 0,
        claim: 'Total linear momentum remains constant in a closed system with zero net external force.',
        supportSourceSnapshotIds: [FIXTURE_IDS.primarySourceId],
      },
    ],
  }
  return validateLearnV2SessionContentCandidate(raw, [FIXTURE_IDS.primarySourceId])
}

export const FIXTURE_STAGE_STATES = {
  beforeResponses: {
    version: LEARN_V2_FORMATIVE_PRACTICE_VERSION,
    currentStage: 'retrieval',
    retrievalApplicability: 'selected',
    activeTestOpen: false,
    applicationSealed: false,
    stages: {
      retrieval: { status: 'delivered_awaiting_response', responseSlotId: FIXTURE_IDS.retrievalSlotId },
      prediction: { status: 'pending_delivery' },
      practice: { status: 'pending_delivery' },
      teach_back: { status: 'awaiting_application_seal' },
    },
  } satisfies LearnSessionStageDeliveryState,
  afterRetrievalAccepted: {
    version: LEARN_V2_FORMATIVE_PRACTICE_VERSION,
    currentStage: 'prediction',
    retrievalApplicability: 'selected',
    activeTestOpen: false,
    applicationSealed: false,
    stages: {
      retrieval: {
        status: 'response_accepted_guide_released',
        responseSlotId: FIXTURE_IDS.retrievalSlotId,
        submissionId: FIXTURE_IDS.retrievalSubmissionId,
        guideReleasedAt: 1_800_000_010_000,
        guideDeliveryExposureId: FIXTURE_IDS.priorExposureId,
      },
      prediction: { status: 'delivered_awaiting_response', responseSlotId: FIXTURE_IDS.predictionSlotId },
      practice: { status: 'pending_delivery' },
      teach_back: { status: 'awaiting_application_seal' },
    },
  } satisfies LearnSessionStageDeliveryState,
  afterPredictionAccepted: {
    version: LEARN_V2_FORMATIVE_PRACTICE_VERSION,
    currentStage: 'practice',
    retrievalApplicability: 'selected',
    activeTestOpen: false,
    applicationSealed: false,
    stages: {
      retrieval: {
        status: 'response_accepted_guide_released',
        responseSlotId: FIXTURE_IDS.retrievalSlotId,
        submissionId: FIXTURE_IDS.retrievalSubmissionId,
        guideReleasedAt: 1_800_000_010_000,
      },
      prediction: {
        status: 'response_accepted_guide_released',
        responseSlotId: FIXTURE_IDS.predictionSlotId,
        submissionId: FIXTURE_IDS.predictionSubmissionId,
        guideReleasedAt: 1_800_000_020_000,
      },
      practice: { status: 'delivered_awaiting_response', responseSlotId: FIXTURE_IDS.practiceSlotId },
      teach_back: { status: 'awaiting_application_seal' },
    },
  } satisfies LearnSessionStageDeliveryState,
  afterPracticeAccepted: {
    version: LEARN_V2_FORMATIVE_PRACTICE_VERSION,
    currentStage: 'independent_application',
    retrievalApplicability: 'selected',
    activeTestOpen: false,
    applicationSealed: false,
    stages: {
      retrieval: {
        status: 'response_accepted_guide_released',
        responseSlotId: FIXTURE_IDS.retrievalSlotId,
        submissionId: FIXTURE_IDS.retrievalSubmissionId,
        guideReleasedAt: 1_800_000_010_000,
      },
      prediction: {
        status: 'response_accepted_guide_released',
        responseSlotId: FIXTURE_IDS.predictionSlotId,
        submissionId: FIXTURE_IDS.predictionSubmissionId,
        guideReleasedAt: 1_800_000_020_000,
      },
      practice: {
        status: 'response_accepted_guide_released',
        responseSlotId: FIXTURE_IDS.practiceSlotId,
        submissionId: FIXTURE_IDS.practiceSubmissionId,
        guideReleasedAt: 1_800_000_030_000,
      },
      teach_back: { status: 'awaiting_application_seal' },
    },
  } satisfies LearnSessionStageDeliveryState,
  afterApplicationSealedAndTeachBackAccepted: {
    version: LEARN_V2_FORMATIVE_PRACTICE_VERSION,
    currentStage: 'completed',
    retrievalApplicability: 'selected',
    activeTestOpen: false,
    applicationSealed: true,
    applicationSubmissionId: FIXTURE_IDS.applicationSubmissionId,
    stages: {
      retrieval: {
        status: 'response_accepted_guide_released',
        responseSlotId: FIXTURE_IDS.retrievalSlotId,
        submissionId: FIXTURE_IDS.retrievalSubmissionId,
        guideReleasedAt: 1_800_000_010_000,
      },
      prediction: {
        status: 'response_accepted_guide_released',
        responseSlotId: FIXTURE_IDS.predictionSlotId,
        submissionId: FIXTURE_IDS.predictionSubmissionId,
        guideReleasedAt: 1_800_000_020_000,
      },
      practice: {
        status: 'response_accepted_guide_released',
        responseSlotId: FIXTURE_IDS.practiceSlotId,
        submissionId: FIXTURE_IDS.practiceSubmissionId,
        guideReleasedAt: 1_800_000_030_000,
      },
      teach_back: {
        status: 'response_accepted_guide_released',
        responseSlotId: FIXTURE_IDS.teachBackSlotId,
        submissionId: FIXTURE_IDS.teachBackSubmissionId,
        guideReleasedAt: 1_800_000_050_000,
      },
    },
  } satisfies LearnSessionStageDeliveryState,
  noPriorTeaching: {
    version: LEARN_V2_FORMATIVE_PRACTICE_VERSION,
    currentStage: 'prediction',
    retrievalApplicability: 'not_applicable_no_prior_teaching',
    activeTestOpen: false,
    applicationSealed: false,
    stages: {
      retrieval: { status: 'not_applicable' },
      prediction: { status: 'delivered_awaiting_response', responseSlotId: FIXTURE_IDS.predictionSlotId },
      practice: { status: 'pending_delivery' },
      teach_back: { status: 'awaiting_application_seal' },
    },
  } satisfies LearnSessionStageDeliveryState,
  unknownHistory: {
    version: LEARN_V2_FORMATIVE_PRACTICE_VERSION,
    currentStage: 'prediction',
    retrievalApplicability: 'retrieval_target_unknown',
    activeTestOpen: false,
    applicationSealed: false,
    stages: {
      retrieval: { status: 'blocked_unknown_target' },
      prediction: { status: 'delivered_awaiting_response', responseSlotId: FIXTURE_IDS.predictionSlotId },
      practice: { status: 'pending_delivery' },
      teach_back: { status: 'awaiting_application_seal' },
    },
  } satisfies LearnSessionStageDeliveryState,
  teachingOnlyReady: {
    version: LEARN_V2_FORMATIVE_PRACTICE_VERSION,
    currentStage: 'explanation',
    retrievalApplicability: 'not_applicable_no_prior_teaching',
    activeTestOpen: false,
    applicationSealed: false,
    stages: {
      retrieval: { status: 'not_applicable' },
      prediction: { status: 'not_applicable' },
      practice: { status: 'not_applicable' },
      teach_back: { status: 'not_applicable' },
    },
  } satisfies LearnSessionStageDeliveryState,
  canvasPracticeActivity: {
    version: LEARN_V2_FORMATIVE_PRACTICE_VERSION,
    currentStage: 'practice',
    retrievalApplicability: 'not_applicable_no_prior_teaching',
    activeTestOpen: false,
    applicationSealed: false,
    stages: {
      retrieval: { status: 'not_applicable' },
      prediction: { status: 'not_applicable' },
      practice: { status: 'delivered_awaiting_response', responseSlotId: FIXTURE_IDS.practiceSlotId },
      teach_back: { status: 'not_applicable' },
    },
  } satisfies LearnSessionStageDeliveryState,
  canvasDirectIndependentApplication: {
    version: LEARN_V2_FORMATIVE_PRACTICE_VERSION,
    currentStage: 'independent_application',
    retrievalApplicability: 'not_applicable_no_prior_teaching',
    activeTestOpen: false,
    applicationSealed: false,
    stages: {
      retrieval: { status: 'not_applicable' },
      prediction: { status: 'not_applicable' },
      practice: { status: 'not_applicable' },
      teach_back: { status: 'not_applicable' },
    },
  } satisfies LearnSessionStageDeliveryState,
  activeTestOpen: {
    version: LEARN_V2_FORMATIVE_PRACTICE_VERSION,
    currentStage: 'independent_application',
    retrievalApplicability: 'selected',
    activeTestOpen: true,
    applicationSealed: false,
    stages: {
      retrieval: { status: 'withheld_test_open' },
      prediction: { status: 'withheld_test_open' },
      practice: { status: 'withheld_test_open' },
      teach_back: { status: 'withheld_test_open' },
    },
  } satisfies LearnSessionStageDeliveryState,
}

export function buildAllTeachingApiFixtures(): {
  today: {
    beforeResponses: LearnTodayTeachingProjection
    afterRetrievalAccepted: LearnTodayTeachingProjection
    afterPredictionAccepted: LearnTodayTeachingProjection
    afterPracticeAccepted: LearnTodayTeachingProjection
    afterAllGuidesReleased: LearnTodayTeachingProjection
    noPriorTeaching: LearnTodayTeachingProjection
    unknownHistory: LearnTodayTeachingProjection
    activeTestOpen: LearnTodayTeachingProjection
    remediation: LearnTodayTeachingProjection
    teachingOnlyLowerTier: LearnTodayTeachingProjection
    legacyBaseline: LearnTodayTeachingProjection
    unavailableByReason: Record<LearnV2PublicTeachingUnavailableReason, LearnTodayTeachingProjection>
  }
  canvas: {
    beforeResponses: LearnCanvasTeachingProjection
    afterRetrievalAccepted: LearnCanvasTeachingProjection
    directIndependentApplication: LearnCanvasTeachingProjection
    afterAllGuidesReleased: LearnCanvasTeachingProjection
    noPriorTeaching: LearnCanvasTeachingProjection
    teachingOnlyLowerTier: LearnCanvasTeachingProjection
    legacyBaseline: LearnCanvasTeachingProjection
    unavailableByReason: Record<LearnV2PublicTeachingUnavailableReason, LearnCanvasTeachingProjection>
  }
} {
  const fullCandidate = createRichT0TeachingCandidateV2({ purpose: 'continuing_lesson', retrievalMode: 'selected' })
  const firstLessonCandidate = createRichT0TeachingCandidateV2({ purpose: 'first_lesson', retrievalMode: 'no_prior_teaching' })
  const unknownHistoryCandidate = createRichT0TeachingCandidateV2({ purpose: 'continuing_lesson', retrievalMode: 'unknown' })
  const remediationCandidate = createRichT0TeachingCandidateV2({ purpose: 'remediation', retrievalMode: 'selected' })
  const teachingOnlyCandidate = createTeachingOnlyLowerTierCandidateV2()
  const legacyCandidate = createLegacyBaselineCandidateV1()

  const todayUnavailable = Object.fromEntries(
    LEARN_V2_PUBLIC_TEACHING_UNAVAILABLE_REASONS.map(reason => [
      reason,
      buildUnavailableTeachingProjection('today', reason, { studySessionId: FIXTURE_IDS.studySessionId }),
    ]),
  ) as Record<LearnV2PublicTeachingUnavailableReason, LearnTodayTeachingProjection>

  const canvasUnavailable = Object.fromEntries(
    LEARN_V2_PUBLIC_TEACHING_UNAVAILABLE_REASONS.map(reason => [
      reason,
      buildUnavailableTeachingProjection('canvas', reason, { threadId: FIXTURE_IDS.threadId, activityId: FIXTURE_IDS.activityId }),
    ]),
  ) as Record<LearnV2PublicTeachingUnavailableReason, LearnCanvasTeachingProjection>

  const sharedToday = {
    player: 'today' as const,
    studySessionId: FIXTURE_IDS.studySessionId,
    sessionContentId: FIXTURE_IDS.sessionContentId,
    contentRevision: 1,
    objectiveMetadata: FIXTURE_OBJECTIVE_METADATA,
    scheduleMetadata: FIXTURE_SCHEDULE_METADATA,
  }
  const sharedCanvas = {
    player: 'canvas' as const,
    threadId: FIXTURE_IDS.threadId,
    activityId: FIXTURE_IDS.activityId,
    sessionContentId: FIXTURE_IDS.sessionContentId,
    contentRevision: 1,
    objectiveMetadata: FIXTURE_OBJECTIVE_METADATA,
    scheduleMetadata: FIXTURE_SCHEDULE_METADATA,
  }

  return {
    today: {
      beforeResponses: projectLearnTeachingForPlayer(fullCandidate, { ...sharedToday, stageState: FIXTURE_STAGE_STATES.beforeResponses }),
      afterRetrievalAccepted: projectLearnTeachingForPlayer(fullCandidate, { ...sharedToday, stageState: FIXTURE_STAGE_STATES.afterRetrievalAccepted }),
      afterPredictionAccepted: projectLearnTeachingForPlayer(fullCandidate, { ...sharedToday, stageState: FIXTURE_STAGE_STATES.afterPredictionAccepted }),
      afterPracticeAccepted: projectLearnTeachingForPlayer(fullCandidate, { ...sharedToday, stageState: FIXTURE_STAGE_STATES.afterPracticeAccepted }),
      afterAllGuidesReleased: projectLearnTeachingForPlayer(fullCandidate, { ...sharedToday, stageState: FIXTURE_STAGE_STATES.afterApplicationSealedAndTeachBackAccepted }),
      noPriorTeaching: projectLearnTeachingForPlayer(firstLessonCandidate, { ...sharedToday, stageState: FIXTURE_STAGE_STATES.noPriorTeaching }),
      unknownHistory: projectLearnTeachingForPlayer(unknownHistoryCandidate, { ...sharedToday, stageState: FIXTURE_STAGE_STATES.unknownHistory }),
      activeTestOpen: projectLearnTeachingForPlayer(fullCandidate, { ...sharedToday, stageState: FIXTURE_STAGE_STATES.activeTestOpen }),
      remediation: projectLearnTeachingForPlayer(remediationCandidate, { ...sharedToday, stageState: FIXTURE_STAGE_STATES.beforeResponses }),
      teachingOnlyLowerTier: projectLearnTeachingForPlayer(teachingOnlyCandidate, { ...sharedToday, stageState: FIXTURE_STAGE_STATES.teachingOnlyReady }),
      legacyBaseline: projectLegacyBaselineForPlayer(legacyCandidate, {
        player: 'today',
        studySessionId: FIXTURE_IDS.studySessionId,
        sessionContentId: FIXTURE_IDS.legacyContentId,
        contentRevision: 1,
      }),
      unavailableByReason: todayUnavailable,
    },
    canvas: {
      beforeResponses: projectLearnTeachingForPlayer(fullCandidate, {
        ...sharedCanvas,
        stageState: FIXTURE_STAGE_STATES.canvasPracticeActivity,
        allowedRoles: ['explanation_body', 'worked_example_body', 'practice_prompt', 'practice_guide', 'independent_application_prompt'],
      }),
      afterRetrievalAccepted: projectLearnTeachingForPlayer(fullCandidate, {
        ...sharedCanvas,
        stageState: FIXTURE_STAGE_STATES.afterRetrievalAccepted,
        allowedRoles: ['retrieval_prompt', 'retrieval_guide', 'prediction_prompt', 'explanation_body', 'worked_example_body'],
      }),
      directIndependentApplication: projectLearnTeachingForPlayer(fullCandidate, {
        ...sharedCanvas,
        stageState: FIXTURE_STAGE_STATES.canvasDirectIndependentApplication,
        allowedRoles: ['independent_application_prompt'],
      }),
      afterAllGuidesReleased: projectLearnTeachingForPlayer(fullCandidate, {
        ...sharedCanvas,
        stageState: FIXTURE_STAGE_STATES.afterApplicationSealedAndTeachBackAccepted,
      }),
      noPriorTeaching: projectLearnTeachingForPlayer(firstLessonCandidate, {
        ...sharedCanvas,
        stageState: FIXTURE_STAGE_STATES.noPriorTeaching,
      }),
      teachingOnlyLowerTier: projectLearnTeachingForPlayer(teachingOnlyCandidate, {
        ...sharedCanvas,
        stageState: FIXTURE_STAGE_STATES.teachingOnlyReady,
      }),
      legacyBaseline: projectLegacyBaselineForPlayer(legacyCandidate, {
        player: 'canvas',
        threadId: FIXTURE_IDS.threadId,
        activityId: FIXTURE_IDS.activityId,
        sessionContentId: FIXTURE_IDS.legacyContentId,
        contentRevision: 1,
        releasedBlockKinds: ['explanation', 'worked_example', 'independent_application'],
      }),
      unavailableByReason: canvasUnavailable,
    },
  }
}
