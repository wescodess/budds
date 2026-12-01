import type { Doc } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import { LEARN_MEASUREMENT_CAPABILITIES, LEARN_MEASUREMENT_STORAGE_VERSION } from '../../shared/learn-v2-measurement-storage-manifest'
import { LEARN_V2_RESPONSE_DELIVERY_PINS_VERSION, learnSequenceSchema } from '../../shared/learn-v2-responses'
import { baselineMasteryScoringArtifacts } from '../../server/utils/learn-v2-mastery-scorer'
import { MEASUREMENT_PUBLICATION_VERSION, measurementDigest, measurementItemAdapters, requireMeasurementCapability, sessionMeasurementScope } from './learnV2MeasurementItems'
import { normalizedInstructionalCaseFingerprints } from './learnV2ArtifactLineage'
import { isLearnV2ContentEvidenceReady } from './learnV2ContentEvidenceReady'
import { getLearnMeasurementScorer } from './learnV2MeasurementScorerInventory'
import { grantLearnAssessmentDeliveryForOwner } from './learnV2AssessmentDelivery'
import { privacyDigest } from './learnV2ResponsePrivacy'
import { LEARN_ARTIFACT_CASE_IDENTITY_VERSION, LEARN_ARTIFACT_PREPARATION_VERSION, LEARN_ARTIFACT_RESERVATION_VERSION,
  type LearnArtifactLookupResult } from '../../shared/learn-v2-artifact-lineage'
import { learnCasePromptsMatch } from '../../shared/learn-v2-case-prompt'
import type { LearnMeasurementItemPins } from '../../shared/learn-v2-measurement'

type ReadCtx = Pick<QueryCtx, 'db'>

async function publishedApplicationCase(ctx: ReadCtx, userId: string, prompt: string) {
  const fingerprints = await normalizedInstructionalCaseFingerprints(prompt, prompt)
  const cases = await ctx.db.query('learnAssessmentCases').withIndex('by_userId_and_scenarioFingerprint_and_solutionFingerprint', q =>
    q.eq('userId', userId).eq('scenarioFingerprint', fingerprints.scenarioFingerprint).eq('solutionFingerprint', fingerprints.solutionFingerprint)).take(2)
  const row = cases[0]
  return cases.length === 1 && row?.usageClass === 'instructional' && row.reservedAt === undefined ? row : null
}

export async function hasPublishedApplicationSeparation(ctx: ReadCtx, userId: string, prompt: string,
  lineage: Extract<LearnArtifactLookupResult, { status: 'bound' }>,
  pins: Pick<LearnMeasurementItemPins, 'itemId' | 'itemRevision' | 'promptDigest' | 'caseId' | 'publicationValidationId'>) {
  const [catalog, application, item, coldCase] = await Promise.all([
    requireMeasurementCapability(ctx, userId), publishedApplicationCase(ctx, userId, prompt), ctx.db.get(pins.itemId), ctx.db.get(pins.caseId),
  ])
  if (!application || !coldCase?.identityValidationId || coldCase.userId !== userId
    || coldCase.usageClass !== 'measurement_reserved' || coldCase.reservedAt === undefined
    || [application, coldCase].some(row => row.identityPolicyVersion !== LEARN_ARTIFACT_CASE_IDENTITY_VERSION)
    || !item?.prompt || item.userId !== userId || item.caseId !== coldCase._id || item.status !== 'published'
    || item.promptDigest !== pins.promptDigest || item.publicationValidationId !== pins.publicationValidationId) return false
  const { prompt: checkPrompt, declaredStimulus, responseSpec } = item
  const [checkFingerprints, checkDigest, applicationDigest] = await Promise.all([
    normalizedInstructionalCaseFingerprints(checkPrompt, checkPrompt),
    measurementDigest({ prompt: checkPrompt, declaredStimulus: declaredStimulus ?? null, responseSpec }),
    measurementDigest({ scenarioFingerprint: application.scenarioFingerprint, solutionFingerprint: application.solutionFingerprint }),
  ])
  if (checkDigest !== pins.promptDigest || checkFingerprints.scenarioFingerprint !== coldCase.scenarioFingerprint
    || [coldCase.scenarioFingerprint, coldCase.solutionFingerprint].includes(application.scenarioFingerprint)
    || learnCasePromptsMatch(checkPrompt, prompt) || declaredStimulus && learnCasePromptsMatch(`${declaredStimulus}\n${checkPrompt}`, prompt)) return false

  const [applicationValidation, coldValidation, publication] = await Promise.all([
    application.identityValidationId ? ctx.db.get(application.identityValidationId) : null,
    ctx.db.get(coldCase.identityValidationId), ctx.db.get(pins.publicationValidationId),
  ])
  const validations = application.identityValidationId ? [coldValidation, publication, applicationValidation] : [coldValidation, publication]
  if (!coldValidation || !publication
    || validations.some(validation => !validation || validation.userId !== userId
      || validation.decision !== 'pass' || validation.evidenceStatus !== 'available' || validation.invalidatedAt !== undefined
      || validation.promptVersion !== MEASUREMENT_PUBLICATION_VERSION || validation.validatorVersion !== measurementItemAdapters.version
      || validation.coverageWatermark !== catalog.historyCoverageWatermark || validation.createdAt < catalog.createdAt
      || !learnSequenceSchema.safeParse(validation.comparedCatalogRevision).success
      || validation.comparedCatalogRevision >= catalog.catalogRevision)) return false
  if (applicationValidation && (applicationValidation.subject.kind !== 'case' || applicationValidation.subject.caseId !== application._id
    || applicationValidation.check !== 'same_case_novelty' || applicationValidation.reasonCode !== 'instructional_holdout_checked'
    || applicationValidation.subjectRevision !== 1 || applicationValidation.subjectDigest !== applicationDigest
    || applicationValidation.comparedCatalogRevision === coldValidation.comparedCatalogRevision)) return false
  if (coldValidation.subject.kind !== 'case' || coldValidation.subject.caseId !== coldCase._id || coldValidation.check !== 'same_case_novelty'
    || publication.subject.kind !== 'item' || publication.subject.itemId !== item._id || publication.check !== 'publication'
    || publication.subjectRevision !== pins.itemRevision || coldValidation.subjectRevision !== publication.subjectRevision
    || coldValidation.subjectDigest !== publication.subjectDigest || coldValidation.corpusDigest !== publication.corpusDigest
    || coldValidation.harnessArtifactDigest !== publication.harnessArtifactDigest
    || coldValidation.comparedCatalogRevision !== item.catalogRevision || publication.comparedCatalogRevision !== item.catalogRevision) return false

  // Only the bound block's complete reservation comparison can cover this publication.
  const { validation } = lineage
  const preparation = validation.preparation
  return validation.comparedCatalogRevision > coldValidation.comparedCatalogRevision
    && validation.coverageWatermark === catalog.historyCoverageWatermark
    && validation.identityPolicyVersion === LEARN_ARTIFACT_CASE_IDENTITY_VERSION
    && validation.noveltyPolicyVersion === LEARN_ARTIFACT_RESERVATION_VERSION
    && validation.validatorVersion === LEARN_ARTIFACT_PREPARATION_VERSION
    && preparation?.kind === 'instructional_reservation'
    && preparation.instrumentationEpoch === catalog.instrumentationEpoch
    && preparation.historyBasisVersion === catalog.historyBasisVersion
    && preparation.historyCompleteness === catalog.historyCompleteness
}

export async function bindSessionApplication(ctx: MutationCtx, userId: string, session: Doc<'studySessions'>, content: Doc<'sessionContent'>, surface: 'today' | 'canvas' = 'today') {
  if (!LEARN_MEASUREMENT_CAPABILITIES.responses || !LEARN_MEASUREMENT_CAPABILITIES.enrollment || !LEARN_MEASUREMENT_CAPABILITIES.delivery) return
  const catalog = await ctx.db.query('learnAssessmentCatalogs').withIndex('by_userId', q => q.eq('userId', userId)).unique()
  if (!catalog?.measurementCapability?.enabled) return
  const historyKnown = catalog.historyCompleteness === 'prospective_complete' && !!catalog.historyBasisVersion
    && !!catalog.historyCoverageWatermark && !!catalog.instrumentationEpoch && session._creationTime >= catalog.createdAt
  const existing = await ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId_and_contextPins_studySessionId', q =>
    q.eq('userId', userId).eq('contextPins.studySessionId', session._id)).take(2)
  if (existing.length) throw new Error('Learn application is already bound')
  const { scope, plan } = await sessionMeasurementScope(ctx, userId, session)
  if (!await isLearnV2ContentEvidenceReady(ctx, userId, content, scope.learningVoidId)) return
  if (session.status !== 'in_progress' || session.startedSessionContentId !== content._id || !content.inputDigest || !content.generatorVersion) throw new Error('Learn application evidence unavailable')
  const blocks = await ctx.db.query('sessionContentBlocks').withIndex('by_userId_and_sessionContentId_and_order', q => q.eq('userId', userId).eq('sessionContentId', content._id)).take(17)
  const prompts = blocks.filter(block => block.kind === 'independent_application' && block.content)
  if (blocks.length > 16 || prompts.length !== 1 || !content.assessmentRubricSnapshot) throw new Error('Learn application prompt unavailable')
  const rubric = JSON.parse(content.assessmentRubricSnapshot) as { version: string }
  const caseRow = await publishedApplicationCase(ctx, userId, prompts[0]!.content!)
  if (!caseRow) throw new Error('Learn application case unavailable')
  const { registry } = await getLearnMeasurementScorer()
  const { binding } = registry.resolveNew({ kind: 'legacy_published', publishedContent: { providerModel: content.providerModel ?? '',
    requestSettingsDigest: (await baselineMasteryScoringArtifacts()).requestSettingsDigest } })
  const claims = await ctx.db.query('sessionContentClaims').withIndex('by_userId_and_sessionContentId_and_order', q => q.eq('userId', userId).eq('sessionContentId', content._id)).take(33)
  const supports = []
  for (const claim of claims) supports.push(...await ctx.db.query('learnClaimSupports').withIndex('by_userId_and_sessionContentClaimId', q => q.eq('userId', userId).eq('sessionContentClaimId', claim._id)).take(9))
  const now = Date.now()
  const id = await ctx.db.insert('learnAssessmentOpportunities', { userId, storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION, createdAt: now,
    ...scope, scopeKind: 'v2', evidenceStatus: 'available',
    contextPins: { kind: 'session', studyPlanId: plan.studyPlanId, studyPlanRevisionId: plan._id, planRevision: plan.revision,
      planRecordRevision: plan.recordRevision!, studySessionId: session._id, sessionRevision: session.revision,
      sessionContentId: content._id, contentRevision: content.revision, contentInputDigest: content.inputDigest, generatorVersion: content.generatorVersion },
    delayedCheckId: await privacyDigest(['learn-v2.session-application.v1', session._id, content._id]), purpose: { kind: 'independent_application' },
    assessmentPins: { kind: 'session_application', caseId: caseRow._id, promptDigest: await privacyDigest(prompts[0]!.content),
      rubricVersion: rubric.version, rubricDigest: await privacyDigest(rubric), supportManifestDigest: await privacyDigest(supports) },
    scoringBinding: binding, phase: 'ready', revision: 1, eligibilityPolicyVersion: 'learn-v2.session-application.v1', operationalEligibility: 'eligible',
    openAt: now, closeAt: Math.min(session.scheduledEndAt === undefined ? 8_640_000_000_000_000 : session.scheduledEndAt + 1, 8_640_000_000_000_000),
    checkSequence: 0, originalSlot: true, deliveryPins: { version: LEARN_V2_RESPONSE_DELIVERY_PINS_VERSION, confidenceRequested: true } })
  await ctx.db.patch(session._id, { assessmentPurpose: 'independent_application', assessmentOpportunityId: id,
    assistanceRevision: session.assistanceRevision ?? (historyKnown ? 0 : undefined) })
  if (surface === 'canvas') return id
  const grant = await grantLearnAssessmentDeliveryForOwner(ctx, userId, { assessmentOpportunityId: id, expectedRevision: 1,
    idempotencyKey: (await privacyDigest(['learn-v2.session-application.v1', session._id])).slice(7), flow: 'today' })
  if (grant.status !== 'granted') throw new Error(`Learn application delivery unavailable: ${grant.status === 'unavailable' ? grant.reasonCodes.join(',') : 'disabled'}`)
  return id
}
