import { patchLearnSession } from './learnV2SessionStates'
import type { Doc } from '../_generated/dataModel'
import type { MutationCtx } from '../_generated/server'
import { LEARN_MEASUREMENT_STORAGE_VERSION } from '../../shared/learn-v2-measurement-storage-manifest'
import { LEARN_V2_RESPONSE_DELIVERY_PINS_VERSION } from '../../shared/learn-v2-responses'
import { baselineMasteryScoringArtifacts } from '../../server/utils/learn-v2-mastery-scorer'
import {
  resolveCertifiedOpenWeightR5Pair,
  sealOpenWeightR5ScorerConfigurationForPair,
  type CertifiedOpenWeightR5Pair,
} from '../../server/utils/learn-open-weight-scorer'
import { resolveLearnBaselineMasteryScorerModel } from '../../server/utils/learn-model-router'
import { LEARN_V2_ASSESSMENT_V2_VERSION, validateLearnV2AssessmentContractV2 } from '../../shared/learn-v2-blueprint'
import { sessionMeasurementScope } from './learnV2MeasurementItems'
import { assessmentCasesForPair, normalizedInstructionalCaseFingerprints } from './learnV2ArtifactLineage'
import { equalGroupsTeachingSolution } from './learnV2EqualGroupsPack'
import {
  computeLearnV2SupportManifestDigest,
  hasLearnV2VerificationPins,
  readLearnV2ContentEvidenceSources,
} from './learnV2ContentEvidenceReady'
import { getLearnMeasurementScorer } from './learnV2MeasurementScorerInventory'
import { getFrozenLearnMeasurementProtocol } from './learnV2MeasurementAssignment'
import { grantLearnAssessmentDeliveryForOwner } from './learnV2AssessmentDelivery'
import { privacyDigest } from './learnV2ResponsePrivacy'
import { hasStoredPilotScope, withPilotMembership } from './learnV2PilotBoundary'
import { insertLearnPinnedAssessment, readLearnPlanPinCatalog, releaseLearnPlanPin } from './learnV2PlanPins'
import { getLiveFolder } from './folderAncestry'
import { isLegacyTeachingAllowed } from './learnV2TeachingLegacyGuard'
import { LearnTeachingUnavailableError, requireTreatmentTeachingRef } from './learnV2TeachingErrors'
import type { StoredLearnTeachingExecutionRef } from './learnV2TeachingExecution'
import type { AnyTeachingTxGuard } from './learnV2TeachingSlice5Guards'

// Both issuers must bind the exact pair authorized for this opening. A failed
// seal cannot fall back to an unrelated published scorer.
export async function resolveApplicationScorerBinding(pair: CertifiedOpenWeightR5Pair | null, providerModel: string) {
  if (pair) return (await sealOpenWeightR5ScorerConfigurationForPair(pair))?.binding ?? null
  const { registry } = await getLearnMeasurementScorer()
  return registry.resolveNew({
    kind: 'legacy_published',
    publishedContent: {
      providerModel,
      requestSettingsDigest: (await baselineMasteryScoringArtifacts()).requestSettingsDigest,
    },
  }).binding
}

export async function bindSessionApplication(
  ctx: MutationCtx,
  userId: string,
  session: Doc<'studySessions'>,
  content: Doc<'sessionContent'>,
  surface: 'today' | 'canvas' = 'today',
  teachingGuard?: AnyTeachingTxGuard,
) {
  const catalog = await readLearnPlanPinCatalog(ctx, userId)
  if (!catalog) return
  const historyKnown = catalog.historyCompleteness === 'prospective_complete' && !!catalog.historyBasisVersion
    && !!catalog.historyCoverageWatermark && !!catalog.instrumentationEpoch && session._creationTime >= catalog.createdAt
  const existing = await ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId_and_contextPins_studySessionId', q =>
    q.eq('userId', userId).eq('contextPins.studySessionId', session._id)).take(2)
  if (existing.length) {
    if (!teachingGuard && existing.some(row => !isLegacyTeachingAllowed([row.teachingExecutionRef]))) {
      throw new Error('Learn application evidence unavailable')
    }
    if (teachingGuard) {
      requireTreatmentTeachingRef(teachingGuard, {
        rawRefs: [session.teachingExecutionRef, content.teachingExecutionRef, ...existing.map(row => row.teachingExecutionRef)],
        pilotAllows: !hasStoredPilotScope(session) && !hasStoredPilotScope(content) && existing.every(row => !hasStoredPilotScope(row)),
        surface: surface === 'canvas' ? 'canvas' : 'other',
      })
    }
    throw new Error('Learn application is already bound')
  }
  const { scope, plan, learningVoid } = await sessionMeasurementScope(ctx, userId, session)
  let teachingRef: StoredLearnTeachingExecutionRef | undefined
  if (!teachingGuard) {
    if (!isLegacyTeachingAllowed([session.teachingExecutionRef, content.teachingExecutionRef, plan.teachingExecutionRef, learningVoid.teachingExecutionRef])) {
      throw new Error('Learn application evidence unavailable')
    }
  } else {
    const [studyPlan, blueprint, folder] = await Promise.all([
      ctx.db.get(plan.studyPlanId),
      ctx.db.get(scope.blueprintRevisionId),
      getLiveFolder(ctx, userId, learningVoid.folderId),
    ])
    if (!studyPlan || studyPlan.userId !== userId || !blueprint || blueprint.userId !== userId || !folder) {
      throw new LearnTeachingUnavailableError()
    }
    teachingRef = requireTreatmentTeachingRef(teachingGuard, {
      rawRefs: [
        session.teachingExecutionRef,
        content.teachingExecutionRef,
        plan.teachingExecutionRef,
        studyPlan.teachingExecutionRef,
        blueprint.teachingExecutionRef,
        learningVoid.teachingExecutionRef,
      ],
      pilotAllows: !hasStoredPilotScope(session) && !hasStoredPilotScope(content)
        && !hasStoredPilotScope(plan) && !hasStoredPilotScope(studyPlan)
        && !hasStoredPilotScope(blueprint) && !hasStoredPilotScope(learningVoid) && !hasStoredPilotScope(folder),
      surface: surface === 'canvas' ? 'canvas' : 'other',
    })
  }
  const pilotSpaceId = hasStoredPilotScope(learningVoid) ? learningVoid._id : undefined
  if (content.pilotSpaceId !== pilotSpaceId) throw new Error('Learn application evidence unavailable')
  const sourceIds = await readLearnV2ContentEvidenceSources(ctx, userId, content, scope.learningVoidId)
  if (!sourceIds) return
  if (session.status !== 'in_progress' || session.startedSessionContentId !== content._id || !content.inputDigest || !content.generatorVersion) throw new Error('Learn application evidence unavailable')
  const blocks = await ctx.db.query('sessionContentBlocks').withIndex('by_userId_and_sessionContentId_and_order', q => q.eq('userId', userId).eq('sessionContentId', content._id)).take(17)
  const prompts = blocks.filter(block => block.kind === 'independent_application' && block.content)
  if (blocks.length > 16 || prompts.length !== 1 || !content.assessmentRubricSnapshot) throw new Error('Learn application prompt unavailable')
  let rubric: { version: string }
  try {
    const parsed: unknown = JSON.parse(content.assessmentRubricSnapshot)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || typeof (parsed as { version?: unknown }).version !== 'string') {
      throw new Error('Learn application rubric unavailable')
    }
    rubric = parsed as { version: string }
  }
  catch (error) {
    if (error instanceof SyntaxError) throw new Error('Learn application rubric unavailable', { cause: error })
    throw error
  }
  if (rubric.version !== scope.assessmentContractVersion) throw new Error('Learn application rubric unavailable')
  const prompt = prompts[0]!.content!
  const fingerprints = await normalizedInstructionalCaseFingerprints(prompt, equalGroupsTeachingSolution(content.generatorVersion, prompt))
  const cases = await assessmentCasesForPair(ctx, userId, fingerprints, pilotSpaceId)
  const caseRow = cases[0]
  if (cases.length !== 1 || !caseRow || caseRow.usageClass !== 'instructional' || caseRow.reservedAt !== undefined) throw new Error('Learn application case unavailable')
  const certifiedR5 = pilotSpaceId ? null : resolveCertifiedOpenWeightR5Pair()
  const protocol = pilotSpaceId ? getFrozenLearnMeasurementProtocol() : null
  const providerModel = certifiedR5?.primaryModel ?? (pilotSpaceId && protocol?.scoringBinding.kind === 'model'
    ? protocol.scoringBinding.requestedModel
    : (resolveLearnBaselineMasteryScorerModel(content.providerModel, undefined, content.modelRoutingVersion) ?? ''))
  if (rubric.version === LEARN_V2_ASSESSMENT_V2_VERSION || scope.assessmentContractVersion === LEARN_V2_ASSESSMENT_V2_VERSION) {
    validateLearnV2AssessmentContractV2(rubric, 'application')
    if (await privacyDigest(rubric) !== scope.assessmentContractDigest) throw new Error('Learn application rubric unavailable')
  }
  const binding = await resolveApplicationScorerBinding(certifiedR5, providerModel)
  if (!binding) throw new Error('Learn application scorer unavailable')
  const claims = await ctx.db.query('sessionContentClaims').withIndex('by_userId_and_sessionContentId_and_order', q => q.eq('userId', userId).eq('sessionContentId', content._id)).take(33)
  const supports: Doc<'learnClaimSupports'>[] = []
  const supportPairs: Array<{ support: Doc<'learnClaimSupports'>, excerpt: Doc<'learnSourceExcerpts'> }> = []
  const pinFullManifest = hasLearnV2VerificationPins(content)
  for (const claim of claims) {
    const claimSupports = await ctx.db.query('learnClaimSupports').withIndex('by_userId_and_sessionContentClaimId', q => q.eq('userId', userId).eq('sessionContentClaimId', claim._id)).take(9)
    supports.push(...claimSupports)
    if (pinFullManifest) {
      for (const support of claimSupports) {
        const excerpt = await ctx.db.get(support.sourceExcerptId)
        if (!excerpt || excerpt.userId !== userId || excerpt.evidencePurgedAt !== undefined) {
          throw new Error('Learn application evidence unavailable')
        }
        supportPairs.push({ support, excerpt })
      }
    }
  }
  const supportManifestDigest = pinFullManifest
    ? await computeLearnV2SupportManifestDigest(content, claims, supportPairs)
    : await privacyDigest(supports)
  const now = Date.now()
  if (pilotSpaceId) ctx = await withPilotMembership(ctx, userId, pilotSpaceId)
  const id = await insertLearnPinnedAssessment(ctx, { userId, storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION, createdAt: now,
    ...scope, scopeKind: 'v2', evidenceStatus: 'available',
    contextPins: { kind: 'session', studyPlanId: plan.studyPlanId, studyPlanRevisionId: plan._id, planRevision: plan.revision,
      planRecordRevision: plan.recordRevision!, studySessionId: session._id, sessionRevision: session.revision,
      sessionContentId: content._id, contentRevision: content.revision, contentInputDigest: content.inputDigest, generatorVersion: content.generatorVersion },
    delayedCheckId: await privacyDigest(['learn-v2.session-application.v1', session._id, content._id]), purpose: { kind: 'independent_application' },
    assessmentPins: { kind: 'session_application', caseId: caseRow._id, promptDigest: await privacyDigest(prompts[0]!.content),
      rubricVersion: rubric.version, rubricDigest: await privacyDigest(rubric), supportManifestDigest },
    scoringBinding: binding, phase: 'ready', revision: 1, eligibilityPolicyVersion: 'learn-v2.session-application.v1', operationalEligibility: 'eligible',
    openAt: now, closeAt: Math.min(session.scheduledEndAt === undefined ? 8_640_000_000_000_000 : session.scheduledEndAt + 1, 8_640_000_000_000_000),
    checkSequence: 0, originalSlot: true, deliveryPins: { version: LEARN_V2_RESPONSE_DELIVERY_PINS_VERSION, confidenceRequested: true },
    ...(teachingRef ? { teachingExecutionRef: teachingRef } : {}) },
  { plan, boundSession: surface !== 'canvas', sourceSnapshotIds: [...sourceIds], catalog })
  await releaseLearnPlanPin(ctx, session.workPlanPinId, userId, { studySessionId: session._id, teachingExecutionRef: session.teachingExecutionRef })
  await patchLearnSession(ctx, session._id, { assessmentPurpose: 'independent_application', assessmentOpportunityId: id,
    assistanceRevision: session.assistanceRevision ?? (historyKnown ? 0 : undefined) })
  if (surface === 'canvas') {
    if (session.canvasColdCheckId) await ctx.db.patch('studyPlans', plan.studyPlanId, { hasCanvasContinuations: true })
    return id
  }
  const grant = await grantLearnAssessmentDeliveryForOwner(ctx, userId, { assessmentOpportunityId: id, expectedRevision: 1,
    idempotencyKey: (await privacyDigest(['learn-v2.session-application.v1', session._id])).slice(7), flow: 'today' }, undefined, undefined, teachingGuard)
  if (grant.status !== 'granted') throw new Error(`Learn application delivery unavailable: ${grant.status === 'unavailable' ? grant.reasonCodes.join(',') : 'disabled'}`)
  return id
}
