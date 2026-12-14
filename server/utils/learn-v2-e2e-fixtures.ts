import type { GenerateParams, GenerateResponse } from './ai-gateway'
import type { SafeFetchResult } from './learn-v2-safe-fetch'
import { isE2eServerMode } from './e2e-mode'
import { LEARN_RICH_CONTENT_VERSION, type LearnRichContentBody } from '../../shared/learn-rich-content'
import type { LearnTeachingSurfaceRole } from '../../shared/learn-v2-formative'
import { LEARN_V2_GENERATION_PAYLOAD_POLICY_VERSION } from '../../shared/learn-v2-learner-brief'
import {
  LEARN_V2_PROSE_COVERAGE_VERSION,
  LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION,
  LEARN_V2_SURFACE_REGISTRY,
  canonicalLearnV2SurfaceText,
  type LearnV2ComparisonGuideMetadata,
  type LearnV2FadedPracticeMetadata,
} from '../../shared/learn-v2-session-content'

export const LEARN_V2_E2E_FOLDER_FIXTURE_FILENAME = 'learn-v2-orbital-mechanics.md'
export const LEARN_V2_E2E_FOLDER_FIXTURE_TEXT = `# Transfer orbits

A transfer orbit is a deliberate path used to move between two orbital energies. For circular orbits, the learner compares the velocity changes required at the departure and arrival points. The maneuver changes velocity at the appropriate orbital points, and those changes alter the spacecraft's orbital energy.

To explain a transfer, identify the initial orbit, the target orbit, the required velocity changes, and why each change occurs at that point. The same reasoning can then be applied to a new pair of circular orbits.
`

type FixtureEnvironment = Record<string, string | undefined>

function isLoopbackConvex(env: FixtureEnvironment) {
  try {
    const url = new URL(env.CONVEX_SITE_URL ?? env.CONVEX_URL ?? '')
    return url.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(url.hostname)
  } catch { return false }
}

async function sha256(value: Uint8Array) {
  const digest = await crypto.subtle.digest('SHA-256', Uint8Array.from(value).buffer)
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('')
}

export async function deterministicLearnV2FolderUpload(
  filename: string,
  bytes: Uint8Array,
  env: FixtureEnvironment = process.env,
): Promise<{ contentHash: string; sourceRevision: string } | null> {
  if (!isE2eServerMode(env) || !isLoopbackConvex(env) || filename !== LEARN_V2_E2E_FOLDER_FIXTURE_FILENAME) return null
  const expected = new TextEncoder().encode(LEARN_V2_E2E_FOLDER_FIXTURE_TEXT)
  if (bytes.length !== expected.length || bytes.some((byte, index) => byte !== expected[index])) return null
  const contentHash = await sha256(bytes)
  return { contentHash, sourceRevision: `sha256:${contentHash}` }
}

export async function deterministicLearnV2FolderEvidence(
  sources: Array<{ alias: string; contentHash: string; sourceRevision: string }>,
  env: FixtureEnvironment = process.env,
): Promise<Map<string, string> | null> {
  if (!isE2eServerMode(env) || !isLoopbackConvex(env) || sources.length === 0) return null
  const contentHash = await sha256(new TextEncoder().encode(LEARN_V2_E2E_FOLDER_FIXTURE_TEXT))
  const sourceRevision = `sha256:${contentHash}`
  if (sources.some(source => source.contentHash !== contentHash || source.sourceRevision !== sourceRevision)) return null
  return new Map(sources.map(source => [source.alias, LEARN_V2_E2E_FOLDER_FIXTURE_TEXT.slice(0, 4_000)]))
}

const assessment = { version: 'learn-v2.assessment.v1', kind: 'bounded_rubric', responseFormat: 'short_text', instructions: 'Explain the supported idea in your own words.', passingScorePercent: 80, criteria: [{ key: 'supported-explanation', description: 'Explains the accepted evidence.', weightPercent: 100 }] } as const

function requestPayload(params: GenerateParams) {
  const message = params.messages.at(-1)?.content
  try { return typeof message === 'string' ? JSON.parse(message) as Record<string, unknown> : {} } catch { return {} }
}

function verifiedCriterionResults(payload: Record<string, unknown>) {
  const rubric = (payload.rubric ?? (payload.objective as { assessmentContract?: unknown } | undefined)?.assessmentContract) as { criteria?: unknown } | undefined
  const criteria = Array.isArray(rubric?.criteria) ? rubric.criteria : []
  return criteria.map((criterion) => ({ key: typeof criterion === 'object' && criterion ? String((criterion as { key?: unknown }).key) : '', awarded: true })).filter(result => result.key)
}

function makeE2eMarkdownBody(text: string, claimOrders: number[]): LearnRichContentBody {
  return {
    version: LEARN_RICH_CONTENT_VERSION,
    segments: [{ kind: 'markdown', source: text, claimOrders: [...claimOrders] }],
  }
}

function buildE2ePhaseDSurface(spec: {
  role: LearnTeachingSurfaceRole
  targetObjectiveId: string
  caseAlias: string | null
  claimOrders: number[]
  text: string
  comparisonGuide?: LearnV2ComparisonGuideMetadata | null
  fadedPractice?: LearnV2FadedPracticeMetadata | null
}) {
  const descriptor = LEARN_V2_SURFACE_REGISTRY[spec.role]
  const body = makeE2eMarkdownBody(spec.text, spec.claimOrders)
  const canonicalText = canonicalLearnV2SurfaceText(body, spec.comparisonGuide ?? null)
  return {
    surfaceId: `surface_${spec.role}`,
    role: spec.role,
    path: descriptor.path,
    targetObjectiveId: spec.targetObjectiveId,
    evidenceGroup: descriptor.evidenceGroup,
    caseRole: descriptor.caseRole,
    caseAlias: spec.caseAlias,
    releaseBoundary: descriptor.releaseBoundary,
    provenanceTier: 'T0_accepted_evidence' as const,
    provenanceLabel: 'source_checked' as const,
    t1Attribution: null,
    body,
    canonicalText,
    ranges: [{
      startCodeUnit: 0,
      endCodeUnit: canonicalText.length,
      kind: 'assertion' as const,
      claimOrders: [...spec.claimOrders],
    }],
    claimOrders: [...spec.claimOrders],
    comparisonGuide: spec.comparisonGuide ?? null,
    fadedPractice: spec.fadedPractice ?? null,
  }
}

function buildE2ePhaseDTeachingContent(payload: Record<string, unknown>, separated: boolean) {
  const brief = (payload.brief && typeof payload.brief === 'object' ? payload.brief : {}) as Record<string, unknown>
  const goal = (brief.goal && typeof brief.goal === 'object' ? brief.goal : brief) as Record<string, unknown>
  const primaryObjective = (goal.primaryObjective && typeof goal.primaryObjective === 'object' ? goal.primaryObjective : {}) as Record<string, unknown>
  const primaryObjectiveId = typeof primaryObjective.alias === 'string' && primaryObjective.alias
    ? primaryObjective.alias
    : typeof primaryObjective.objectiveId === 'string' && primaryObjective.objectiveId
      ? primaryObjective.objectiveId
      : 'obj_01'
  const primarySources = Array.isArray(payload.primarySources) ? payload.primarySources : []
  const primarySourceAlias = typeof (primarySources[0] as { alias?: unknown } | undefined)?.alias === 'string'
    ? String((primarySources[0] as { alias: string }).alias)
    : 'src_01'
  const retrievalSources = Array.isArray(payload.retrievalSources) ? payload.retrievalSources : []
  const retrievalSourceAlias = typeof (retrievalSources[0] as { alias?: unknown } | undefined)?.alias === 'string'
    ? String((retrievalSources[0] as { alias: string }).alias)
    : primarySourceAlias
  const purpose = typeof payload.purpose === 'string' ? payload.purpose : 'first_lesson'
  const workload = payload.workload === 'calibration_compact' ? 'calibration_compact' : 'standard'
  const rawRetrievalTarget = brief.retrievalTarget && typeof brief.retrievalTarget === 'object'
    ? brief.retrievalTarget as Record<string, unknown>
    : null
  const rawPriorDeliveryRef = rawRetrievalTarget?.priorDeliveryRef && typeof rawRetrievalTarget.priorDeliveryRef === 'object'
    ? rawRetrievalTarget.priorDeliveryRef as Record<string, unknown>
    : null
  const retrievalObjectiveAlias = typeof rawRetrievalTarget?.objectiveAlias === 'string'
    ? rawRetrievalTarget.objectiveAlias
    : typeof rawRetrievalTarget?.targetObjectiveId === 'string'
      ? rawRetrievalTarget.targetObjectiveId
      : null
  const retrievalExposureAlias = typeof rawPriorDeliveryRef?.exposureAlias === 'string'
    ? rawPriorDeliveryRef.exposureAlias
    : typeof rawRetrievalTarget?.priorDeliveryExposureId === 'string'
      ? rawRetrievalTarget.priorDeliveryExposureId
      : null
  const retrievalSelected = rawRetrievalTarget?.status === 'selected'
    && retrievalObjectiveAlias !== null
    && retrievalExposureAlias !== null

  const retrievalState = retrievalSelected
    ? {
        status: 'selected' as const,
        targetObjectiveId: retrievalObjectiveAlias,
        priorDeliveryExposureId: retrievalExposureAlias,
      }
    : rawRetrievalTarget?.status === 'retrieval_target_unknown'
      ? { status: 'retrieval_target_unknown' as const }
      : {
          status: 'not_applicable_no_prior_teaching' as const,
          briefMarker: rawRetrievalTarget?.briefMarker === 'entry_recall' ? 'entry_recall' as const : 'no_prior_target' as const,
        }

  const finalStepSummary = 'Compare the departure and arrival velocity changes to complete the orbital transfer.'
  const claims: Array<Record<string, unknown>> = [
    {
      order: 0,
      claim: 'A transfer orbit uses velocity changes at departure and arrival points to move between two orbital energies.',
      provenanceTier: 'T0_accepted_evidence',
      evidenceGroup: 'primary',
      targetObjectiveId: primaryObjectiveId,
      supportSourceSnapshotIds: [primarySourceAlias],
      t1Attribution: null,
    },
    {
      order: 1,
      claim: 'Explaining a transfer identifies the initial orbit, target orbit, and required velocity changes at each point.',
      provenanceTier: 'T0_accepted_evidence',
      evidenceGroup: 'primary',
      targetObjectiveId: primaryObjectiveId,
      supportSourceSnapshotIds: [primarySourceAlias],
      t1Attribution: null,
    },
  ]

  const surfaces = []
  if (retrievalSelected) {
    const retrievalTargetId = retrievalObjectiveAlias!
    claims.push({
      order: 2,
      claim: 'Prior orbital transfer reasoning relies on comparing energy changes at departure and arrival.',
      provenanceTier: 'T0_accepted_evidence',
      evidenceGroup: 'retrieval',
      targetObjectiveId: retrievalTargetId,
      supportSourceSnapshotIds: [retrievalSourceAlias],
      t1Attribution: null,
    })
    surfaces.push(
      buildE2ePhaseDSurface({
        role: 'retrieval_prompt',
        targetObjectiveId: retrievalTargetId,
        caseAlias: null,
        claimOrders: [2],
        text: 'Recall how velocity changes alter orbital energy during a transfer between circular orbits.',
      }),
      buildE2ePhaseDSurface({
        role: 'retrieval_guide',
        targetObjectiveId: retrievalTargetId,
        caseAlias: null,
        claimOrders: [2],
        text: 'Reference check: velocity changes at departure and arrival points shift orbital energy between circular orbits.',
        comparisonGuide: {
          feedbackMode: 'reference_comparison',
          evaluationStatus: 'not_evaluated',
          essentialPoints: ['Velocity changes at departure and arrival shift orbital energy.'],
        },
      }),
    )
  }

  surfaces.push(
    buildE2ePhaseDSurface({
      role: 'prediction_prompt',
      targetObjectiveId: primaryObjectiveId,
      caseAlias: null,
      claimOrders: [0],
      text: 'Before reading the explanation, predict how velocity changes at departure and arrival move a spacecraft between two circular orbits.',
    }),
    buildE2ePhaseDSurface({
      role: 'prediction_guide',
      targetObjectiveId: primaryObjectiveId,
      caseAlias: null,
      claimOrders: [1],
      text: 'Reference comparison: identify the initial orbit, target orbit, and why velocity changes occur at departure and arrival.',
      comparisonGuide: {
        feedbackMode: 'reference_comparison',
        evaluationStatus: 'not_evaluated',
        essentialPoints: ['Identify initial orbit, target orbit, and the velocity changes at departure and arrival.'],
      },
    }),
    buildE2ePhaseDSurface({
      role: 'explanation_body',
      targetObjectiveId: primaryObjectiveId,
      caseAlias: null,
      claimOrders: [0],
      text: 'A transfer orbit is a deliberate path between two orbital energies driven by velocity changes at departure and arrival.',
    }),
    buildE2ePhaseDSurface({
      role: 'worked_example_body',
      targetObjectiveId: primaryObjectiveId,
      caseAlias: 'case_e2e_worked',
      claimOrders: [0],
      text: 'Worked example: moving from a low circular orbit to a higher circular orbit requires a departure velocity increase and an arrival circularization burn.',
    }),
    buildE2ePhaseDSurface({
      role: 'practice_prompt',
      targetObjectiveId: primaryObjectiveId,
      caseAlias: 'case_e2e_practice',
      claimOrders: [0],
      text: 'Faded practice: Step 1 identifies the initial circular orbit; Step 2 identifies the target orbit; complete Step 3 by comparing the velocity changes.',
      fadedPractice: { totalSteps: 3, suppliedStepCount: 2, omittedStepIndexes: [2], finalStepSummary },
    }),
    buildE2ePhaseDSurface({
      role: 'practice_guide',
      targetObjectiveId: primaryObjectiveId,
      caseAlias: 'case_e2e_practice',
      claimOrders: [1],
      text: `Practice guide: confirm Step 3. ${finalStepSummary}`,
      comparisonGuide: {
        feedbackMode: 'reference_comparison',
        evaluationStatus: 'not_evaluated',
        essentialPoints: [finalStepSummary],
      },
      fadedPractice: { totalSteps: 3, suppliedStepCount: 2, omittedStepIndexes: [2], finalStepSummary },
    }),
  )

  if (!separated) {
    surfaces.push(
      buildE2ePhaseDSurface({
        role: 'independent_application_prompt',
        targetObjectiveId: primaryObjectiveId,
        caseAlias: 'case_e2e_application',
        claimOrders: [0],
        text: 'Independent transfer application: for a new pair of circular orbits, explain the departure and arrival velocity changes required to transfer between them.',
      }),
    )
  }

  surfaces.push(
    buildE2ePhaseDSurface({
      role: 'teach_back_prompt',
      targetObjectiveId: primaryObjectiveId,
      caseAlias: null,
      claimOrders: [0],
      text: 'Teach it back in your own words: why does a transfer orbit require velocity changes at both departure and arrival?',
    }),
    buildE2ePhaseDSurface({
      role: 'teach_back_guide',
      targetObjectiveId: primaryObjectiveId,
      caseAlias: null,
      claimOrders: [1],
      text: 'Teach-back reference: the first velocity change enters the transfer trajectory and the second matches the target orbital energy.',
      comparisonGuide: {
        feedbackMode: 'reference_comparison',
        evaluationStatus: 'not_evaluated',
        essentialPoints: ['Departure enters the transfer path and arrival matches the target orbital energy.'],
      },
    }),
  )

  return {
    version: LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION,
    proseCoverageVersion: LEARN_V2_PROSE_COVERAGE_VERSION,
    richContentVersion: LEARN_RICH_CONTENT_VERSION,
    purpose,
    workload,
    primaryObjectiveId,
    retrievalState,
    teachingAvailability: 't0_backed' as const,
    assessmentEligibility: 'eligible_t0' as const,
    assessmentRubric: null,
    surfaces,
    claims,
    remediationManifest: null,
  }
}

export function deterministicLearnV2Completion(params: GenerateParams): GenerateResponse | null {
  if (!isE2eServerMode()) return null
  const schemaName = params.jsonSchema?.name
  const payload = requestPayload(params)
  let content: unknown = null
  if (schemaName === 'learn_v2_blueprint_candidate_v1') {
    const aliases = Array.isArray(payload.sources) ? payload.sources.map(source => typeof source === 'object' && source ? (source as { alias?: unknown }).alias : undefined).filter((alias): alias is string => typeof alias === 'string') : []
    const alias = aliases[0] ?? 'source-001'
    const milestones = ['foundation', 'practice', 'application'].map((key, order) => ({ key, order, title: `E2E ${key}`, description: `Deterministic ${key} milestone.` }))
    content = { version: 'learn-v2.blueprint-candidate.v1', generatorVersion: 'budds-e2e-fixture.v1', milestones, objectives: Array.from({ length: 6 }, (_, order) => ({ key: `objective-${order + 1}`, milestoneKey: milestones[Math.min(2, Math.floor(order / 2))]!.key, order, title: `E2E objective ${order + 1}`, capability: `Apply supported concept ${order + 1}.`, estimatedMinutes: 15, coverage: 'strong', gapReason: null, sourceAliases: [alias], gapSourceAliases: [], prerequisiteObjectiveKeys: order === 0 ? [] : [`objective-${order}`], assessmentContract: assessment })) }
  } else if (schemaName === 'learn_v2_session_content') {
    const aliases = Array.isArray(payload.sources) ? payload.sources.map(source => typeof source === 'object' && source ? (source as { alias?: unknown }).alias : undefined).filter((alias): alias is string => typeof alias === 'string') : []
    const alias = aliases[0] ?? 'source-001'
    const kinds = ['retrieval', 'objective', 'cold_attempt', 'explanation', 'worked_example', 'faded_example', 'independent_application', 'confidence_teach_back', 'misconception_feedback', 'next_review']
    content = { version: 'learn-v2.session-content.v1', generatorVersion: 'budds-e2e-fixture.v1', assessmentRubric: assessment, blocks: kinds.map((kind, order) => ({ order, kind, content: `Deterministic ${kind} supported by accepted evidence.`, claimOrders: [0] })), claims: [{ order: 0, claim: 'The deterministic fixture only presents accepted evidence.', supportSourceSnapshotIds: [alias] }] }
  } else if (schemaName === 'learn_v2_separated_teaching_content' || payload.policyVersion === LEARN_V2_GENERATION_PAYLOAD_POLICY_VERSION) {
    content = buildE2ePhaseDTeachingContent(payload, schemaName === 'learn_v2_separated_teaching_content')
  } else if (schemaName === 'learn_v2_held_out_application') {
    const primaryObjectiveId = typeof payload.primaryObjectiveId === 'string' && payload.primaryObjectiveId ? payload.primaryObjectiveId : 'objective-001'
    const primarySources = Array.isArray(payload.primarySources) ? payload.primarySources : []
    const primarySourceAlias = typeof (primarySources[0] as { alias?: unknown } | undefined)?.alias === 'string'
      ? String((primarySources[0] as { alias: string }).alias)
      : 'source-001'
    content = {
      version: LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION,
      proseCoverageVersion: LEARN_V2_PROSE_COVERAGE_VERSION,
      richContentVersion: LEARN_RICH_CONTENT_VERSION,
      purpose: typeof payload.purpose === 'string' ? payload.purpose : 'first_lesson',
      primaryObjectiveId,
      surface: buildE2ePhaseDSurface({
        role: 'independent_application_prompt',
        targetObjectiveId: primaryObjectiveId,
        caseAlias: 'case_e2e_held_out_app',
        claimOrders: [0],
        text: 'Held-out transfer application: determine the departure and arrival velocity changes needed to move between two new circular orbits.',
      }),
      claims: [{
        order: 0,
        claim: 'Transfer orbits require velocity changes at departure and arrival points to shift between two orbital energies.',
        provenanceTier: 'T0_accepted_evidence',
        evidenceGroup: 'primary',
        targetObjectiveId: primaryObjectiveId,
        supportSourceSnapshotIds: [primarySourceAlias],
        t1Attribution: null,
      }],
    }
  } else if (schemaName === 'learn_v2_publication_verification_v1') {
    const entailmentPairs = Array.isArray(payload.entailmentPairs) ? payload.entailmentPairs as Array<{ claimOrder: number, sourceAlias: string, excerptAlias: string, excerptDigest: string }> : []
    const surfaces = Array.isArray(payload.surfaces) ? payload.surfaces as Array<{ surfaceId: string, role: string, canonicalTextDigest: string }> : []
    const appCheck = payload.applicationSeparationCheck && typeof payload.applicationSeparationCheck === 'object'
      ? payload.applicationSeparationCheck as { applicationSurfaceId: string, applicationCanonicalTextDigest: string }
      : null
    content = {
      version: LEARN_V2_PROSE_COVERAGE_VERSION,
      surfaceManifestDigest: String(payload.surfaceManifestDigest ?? ''),
      entailmentDecisions: entailmentPairs.map(pair => ({
        claimOrder: pair.claimOrder,
        sourceAlias: pair.sourceAlias,
        excerptAlias: pair.excerptAlias,
        excerptDigest: pair.excerptDigest,
        decision: 'entailed',
        verifierVersion: 'learn-v2.entailment.v2',
        confidence: 0.95,
      })),
      surfaceVerdicts: surfaces.map(surface => ({
        surfaceId: surface.surfaceId,
        role: surface.role,
        canonicalTextDigest: surface.canonicalTextDigest,
        decision: 'pass',
        tierPolicyCompliant: true,
        verifierVersion: LEARN_V2_PROSE_COVERAGE_VERSION,
        confidence: 0.95,
        reasonCodes: [],
      })),
      retrievalTargetVerdict: null,
      remediationChangeVerdict: null,
      applicationSeparationVerdict: appCheck
        ? {
            decision: 'pass',
            applicationSurfaceId: appCheck.applicationSurfaceId,
            applicationCanonicalTextDigest: appCheck.applicationCanonicalTextDigest,
            holdsOutApplication: true,
            confidence: 0.95,
            reasonCodes: [],
          }
        : null,
    }
  } else if (schemaName === 'learn_v2_claim_entailment_verification') {
    const pairs = Array.isArray(payload.pairs) ? payload.pairs : []
    content = { version: 'learn-v2.entailment.v2', decisions: pairs.map((pair) => ({ claimOrder: Number((pair as { claimOrder?: unknown }).claimOrder), sourceSnapshotId: String((pair as { sourceSnapshotId?: unknown }).sourceSnapshotId), sourceExcerptId: String((pair as { sourceExcerptId?: unknown }).sourceExcerptId), decision: 'entailed', verifierVersion: 'learn-v2.entailment.v2', confidence: 1 })) }
  } else if (schemaName === 'learn_v2_calibration_score') {
    content = { criterionResults: verifiedCriterionResults(payload).map(result => ({ ...result, rationale: 'Supported by the deterministic accepted evidence.' })) }
  } else if (schemaName === 'learn_v2_mastery_score') {
    content = { criterionResults: verifiedCriterionResults(payload), misconceptionTags: [] }
  }
  if (!content) return null
  const responseId = schemaName ? `e2e-deterministic-${schemaName}` : 'e2e-deterministic-response'
  return { id: responseId, model: params.model?.trim() || 'budds-e2e-fixture.v1', choices: [{ index: 0, message: { role: 'assistant', content: JSON.stringify(content) }, finish_reason: 'stop' }], usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 } }
}

export function deterministicLearnV2Source(url: string): SafeFetchResult | null {
  if (!isE2eServerMode()) return null
  const finalUrl = new URL(url)
  if (finalUrl.protocol !== 'https:' || finalUrl.hostname !== 'e2e.budds.invalid') throw new Error('E2E source fixture only permits e2e.budds.invalid')
  return { finalUrl: finalUrl.toString(), publicLocator: `${finalUrl.origin}/`, contentHash: 'e'.repeat(64), contentType: 'text/html', wireBytes: 128, decodedBytes: 128, excerpt: 'Deterministic accepted evidence for the Learn V2 browser journey.', trustClassification: 'untrusted_source_data', rights: { status: 'permitted', provenance: 'html_license', policyVersion: 'learn-v2.rights.v2' }, fetchPolicyVersion: 'learn-v2.fetch.v2' }
}
