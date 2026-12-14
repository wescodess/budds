import { privacyDigest } from '../../convex/lib/learnV2ResponsePrivacy'
import { measurementSupportPins } from '../../convex/lib/learnV2MeasurementEvidenceReads'
import { seedPostSealStorage } from './learn-v2-post-seal-storage'
import { deriveLearnScorerConfiguration } from '../../shared/learn-v2-measurement'
import { composeAdaptiveActivityPlan } from '../../shared/learn-adaptive-activity-plan'
import type { MutationCtx } from '../../convex/_generated/server'
import type { Doc, Id } from '../../convex/_generated/dataModel'
import type { LearnMeasurementCollection } from '../../shared/learn-v2-measurement-storage-manifest'
import { LEARN_V2_MEASUREMENT_REPORT_VERSION, LEARN_V2_MEASUREMENT_REPORT_SOURCE_VERSION, deriveLearnReportComputationKeys } from '../../shared/learn-v2-measurement-report'
import { emptyMeasurementReportCell } from './learn-v2-measurement-report'
import { LEARN_ARTIFACT_LINEAGE_VERSION } from '../../shared/learn-v2-artifact-lineage'

export const STORAGE_CANARIES = {
  prompt: 'private-unseen-item-prompt', key: 'private-answer-key', solution: 'private-reference-solution',
  rubric: 'private-rubric-description', locator: 'private-source-locator', configuration: 'private-scorer-configuration',
  seed: 'private-randomization-seed', answer: 'the learner independently wrote this answer',
} as const

export async function seedMeasurementStorage(ctx: Pick<MutationCtx, 'db'>, userId: string) {
  const now = 1_800_000_000_000
  const base = { userId, storageVersion: 'learn-v2.measurement-storage.v1' as const, createdAt: now }
  const evidenceStatus = 'available' as const
  const folderId = await ctx.db.insert('folders', { userId, name: 'Measurement storage fixture', documentCount: 0 })
  const documentId = await ctx.db.insert('documents', { userId, folderId, filename: 'fixture.txt', fileSize: 1, status: 'success', sourceRevision: 'source.r1', contentHash: 'source-hash' })
  const learningVoidId = await ctx.db.insert('learningVoids', { userId, folderId, title: 'Fixture Void', status: 'active', revision: 1, createdAt: now, updatedAt: now })
  const blueprintId = await ctx.db.insert('learnBlueprints', { userId, learningVoidId, revision: 1, createdAt: now })
  const blueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', { userId, learningVoidId, blueprintId, revision: 1, recordRevision: 1, status: 'active', createdAt: now, updatedAt: now })
  const objectiveId = await ctx.db.insert('learnObjectives', { userId, blueprintRevisionId, order: 0, title: 'Fixture capability' })
  const capability = { learningVoidId, blueprintRevisionId, objectiveId, blueprintRecordRevision: 1, assessmentContractVersion: 'assessment.v1', assessmentContractDigest: 'assessment-digest', depth: 'working' as const }
  const sourceIdentityId = await ctx.db.insert('learnSourceIdentities', { userId, learningVoidId, origin: 'folder_document', externalKey: 'fixture-source', folderDocumentId: documentId })
  const sourceSnapshotId = await ctx.db.insert('learnSourceSnapshots', { userId, learningVoidId, sourceIdentityId, revision: 1, recordRevision: 1, status: 'user_accepted', effectiveStatus: 'user_accepted', rightsStatus: 'permitted', conflictStatus: 'clear', contentHash: 'source-hash', sourceRevision: 'source.r1', createdAt: now })
  const sourceExcerptId = await ctx.db.insert('learnSourceExcerpts', { userId, sourceSnapshotId, locator: 'https://example.com/', privateLocator: STORAGE_CANARIES.locator, excerpt: 'Source rule', rightsStatus: 'permitted' })
  const studyPlanId = await ctx.db.insert('studyPlans', { userId, learningVoidId, revision: 1, createdAt: now })
  const studyPlanRevisionId = await ctx.db.insert('studyPlanRevisions', { userId, learningVoidId, studyPlanId, revision: 1, recordRevision: 1, status: 'active', createdAt: now })
  const studySessionId = await ctx.db.insert('studySessions', { userId, studyPlanRevisionId, primaryObjectiveId: objectiveId, status: 'ready', revision: 1, scheduledStartAt: now })
  const sessionContentId = await ctx.db.insert('sessionContent', { userId, studySessionId, revision: 1, status: 'published', createdAt: now })
  const threadId = await ctx.db.insert('learningThreads', { userId, authorityKind: 'standalone', originalNeed: 'A diagnostic', outcomeProvenance: 'need_fallback', intent: 'explore', availableTime: '15', sourceScope: { kind: 'none' }, evidenceState: 'none', lifecycle: 'ready', revision: 1, createdAt: now, updatedAt: now })
  const plan = await composeAdaptiveActivityPlan({
    activityId: `diagnostic:${String(threadId)}`, threadId: String(threadId), boundaryOrdinal: 1, planRevision: 1,
    activityClass: 'non_factual', intent: 'explore', objectiveId: null, purpose: 'Record a starting point.', reasonCode: 'standalone_diagnostic',
    primitiveSequence: [{ type: 'diagnostic_prompt', action: 'submit_response', props: { prompt: 'What do you know?', responseFormat: 'short_text', assistance: 'none' } }],
    requiredAction: { kind: 'submit_response', label: 'Save response' }, evaluationContract: { version: 'learn-adaptive.evaluation.v1', kind: 'learner_response', responseFormat: 'short_text', passingScorePercent: null },
    accessibilityMetadata: { heading: 'Starting point', instructions: 'Answer the prompt.', focusTargetTestId: 'learn-primitive-diagnostic-prompt', liveRegionMode: 'polite' },
    pins: { learningVoidId: null, blueprintRevisionId: null, objectiveId: null, sessionContentId: null }, evidenceReferences: [],
    generationInputs: { sessionContentRevision: null, sessionContentInputDigest: null, generatorVersion: null },
    decisionInputs: { intentRevision: 1, routerVersion: 'learn-adaptive.preparing-diagnostic.v1', availableTime: '15', sourceState: 'none', sourceInputs: [], priorActivityId: null, priorAttemptId: null, priorOutcome: null, assistance: 'none', confidence: null },
  })
  const activityId = await ctx.db.insert('learningThreadActivities', {
    userId, threadId, activityId: plan.activityId, boundaryOrdinal: 1, planRevision: 1, activityClass: 'non_factual', status: 'started',
    planVersion: plan.planVersion, replayVersion: plan.replayVersion, contractVersion: plan.contractVersion, rendererVersion: plan.rendererVersion,
    validationVersion: plan.validationVersion, sequenceValidationVersion: plan.sequenceValidationVersion, fallbackVersion: plan.fallbackVersion,
    intent: plan.intent, objectiveId: null, purpose: plan.purpose, reasonCode: plan.reasonCode, primitivePlan: plan.primitivePlan,
    requiredAction: plan.requiredAction, evaluationContract: plan.evaluationContract, fallback: plan.fallback, accessibilityMetadata: plan.accessibilityMetadata,
    learningVoidId: null, blueprintRevisionId: null, sessionContentId: null, evidenceReferences: [], generationInputs: plan.generationInputs,
    decisionInputs: plan.decisionInputs, replacesActivityId: null, canonicalInputSnapshot: plan.canonicalInputSnapshot, inputDigest: plan.inputDigest,
    createdAt: now, updatedAt: now,
  })
  const jobId = await ctx.db.insert('learnJobs', { userId, learningVoidId, type: 'measurement_fixture', status: 'succeeded', revision: 1, idempotencyKey: 'fixture-job' })
  const contextPins = { kind: 'session' as const, studyPlanId, studyPlanRevisionId, planRevision: 1, planRecordRevision: 1, studySessionId, sessionRevision: 1, sessionContentId, contentRevision: 1, contentInputDigest: 'content-digest', generatorVersion: 'generator.v1' }
  const scope = { scopeKind: 'v2' as const, ...capability, contextPins }
  const scoringBinding = { kind: 'model' as const, configurationId: 'fixture-scorer', configurationVersion: 'config.v1', configurationDigest: 'a'.repeat(64), requestedModel: 'fixture-model', routingMode: 'legacy_auto' as const, endpoint: null, scorerVersion: 'learn-v2.mastery-scorer.v1', promptVersion: 'prompt.v1', responseSchemaVersion: 'verdict.v1', parserVersion: 'parser.v1', guardVersion: 'guard.v1', thresholdVersion: 'threshold.v1', thresholdPercent: 80 as const, transitionVersion: 'learn-v2.mastery-transition.v1' as const }
  const catalogId = await ctx.db.insert('learnAssessmentCatalogs', { ...base, catalogRevision: 1, instrumentationEpoch: 'fixture-epoch', historyCompleteness: 'prospective_complete', historyBasisVersion: 'history.v1', historyCoverageWatermark: 'history-watermark' })
  const caseId = await ctx.db.insert('learnAssessmentCases', { ...base, caseKey: 'case-a', scenarioFingerprint: 'scenario-hash', solutionFingerprint: 'solution-hash', identityPolicyVersion: 'identity.v1', usageClass: 'unknown' })
  const familyId = await ctx.db.insert('learnMeasurementFamilies', { ...base, ...capability, evidenceStatus, familyKey: 'family', revision: 1, recordRevision: 1, equivalenceVersion: 'equivalence.v1', equivalenceDescriptor: { operation: 'apply', contentCoverage: 'one rule', transferDemand: 'new case', responseModality: 'text', scoreScale: 'percent_0_100', criteriaDigest: 'criteria-hash', thresholdVersion: 'threshold.v1', rationale: 'Fixture only', difficultyPrior: 'unknown' }, coreFormCount: 3, totalFormCount: 3, validationArtifactDigest: 'artifact-hash', status: 'quarantined', reasonCode: 'fixture' })
  const itemId = await ctx.db.insert('learnMeasurementItems', { ...base, ...capability, evidenceStatus, familyId, familyRevision: 1, itemKey: 'item-a', revision: 1, caseId, formLabel: 'A', reserve: false, prompt: STORAGE_CANARIES.prompt, declaredStimulus: 'Hypothetical stimulus', promptDigest: 'prompt-hash', responseSpec: { kind: 'bounded_rubric', version: 'response.v1', maxCodeUnits: 12000 }, scoringSpecRevision: 1, scoringSpecDigest: 'spec-hash', generatorVersion: 'generator.v1', generationJobId: jobId, inputDigest: 'input-hash', catalogRevision: 1, supportManifestDigest: 'support-hash', status: 'candidate' })
  const scoringSpecId = await ctx.db.insert('learnMeasurementScoringSpecs', { ...base, ...capability, evidenceStatus, itemId, revision: 1, digest: 'spec-hash', payload: { kind: 'bounded_rubric', keyInsufficientReason: 'Reasoning required', criteria: [{ key: STORAGE_CANARIES.key, description: STORAGE_CANARIES.rubric, weightPercent: 100 }] }, referenceSolution: STORAGE_CANARIES.solution, derivation: 'Source-bound derivation', scoringBinding })
  const validationId = await ctx.db.insert('learnMeasurementValidations', { ...base, ...capability, evidenceStatus, subject: { kind: 'item', itemId }, subjectRevision: 1, subjectDigest: 'item-hash', check: 'publication', decision: 'pass', reasonCode: 'fixture_only', validatorVersion: 'validator.v1', validatorModel: null, promptVersion: 'validation.v1', harnessArtifactDigest: 'harness-hash', comparedCatalogRevision: 1, corpusDigest: 'corpus-hash', coverageWatermark: 'coverage' })
  await ctx.db.patch(caseId, { usageClass: 'measurement_reserved', identityValidationId: validationId, reservedAt: now })
  await ctx.db.patch(familyId, { validationId, status: 'provisional_equivalent' })
  await ctx.db.patch(itemId, { scoringSpecId, publicationValidationId: validationId, status: 'published' })
  const claimId = await ctx.db.insert('learnMeasurementClaims', { ...base, ...capability, evidenceStatus, itemId, scoringSpecId, order: 0, part: 'key', claim: STORAGE_CANARIES.key, claimDigest: 'claim-hash', revision: 1 })
  const supportId = await ctx.db.insert('learnMeasurementSupports', { ...base, ...capability, evidenceStatus, claimId, itemId, scoringSpecId, sourceSnapshotId, sourceSnapshotRevision: 1, sourceRecordRevision: 1, sourceContentHash: 'source-hash', sourceRevision: 'source.r1', sourceExcerptId, excerptDigest: 'excerpt-hash', locatorDigest: STORAGE_CANARIES.locator, supportRevision: 1, supportDigest: 'support-hash', rightsStatus: 'permitted', accessStatus: 'available', conflictStatus: 'none', entailment: 'entailed', verifierVersion: 'verifier.v1', verifierModel: 'fixture-verifier' })
  const itemPins = { itemId, itemRevision: 1, promptDigest: 'prompt-hash', caseId, familyId, familyRevision: 1, formLabel: 'A', equivalenceVersion: 'equivalence.v1', noveltyPolicyVersion: 'novelty.v1', scoringSpecId, scoringSpecRevision: 1, scoringSpecDigest: 'spec-hash', supportManifestDigest: 'support-hash', publicationValidationId: validationId }
  const otherForms = []
  for (const formLabel of ['B', 'C']) {
    const otherCaseId = await ctx.db.insert('learnAssessmentCases', { ...base, caseKey: `case-${formLabel}`, scenarioFingerprint: `scenario-${formLabel}`, solutionFingerprint: `solution-${formLabel}`, identityPolicyVersion: 'identity.v1', identityValidationId: validationId, usageClass: 'measurement_reserved', reservedAt: now })
    const otherItemId = await ctx.db.insert('learnMeasurementItems', { ...base, ...capability, evidenceStatus, familyId, familyRevision: 1, itemKey: `item-${formLabel}`, revision: 1, caseId: otherCaseId, formLabel, reserve: false, prompt: `${STORAGE_CANARIES.prompt}-${formLabel}`, declaredStimulus: 'Hypothetical stimulus', promptDigest: `prompt-${formLabel}`, responseSpec: { kind: 'bounded_rubric', version: 'response.v1', maxCodeUnits: 12000 }, scoringSpecRevision: 1, scoringSpecDigest: `spec-${formLabel}`, generatorVersion: 'generator.v1', generationJobId: jobId, inputDigest: 'input-hash', catalogRevision: 1, supportManifestDigest: 'support-hash', status: 'candidate' })
    const otherSpecId = await ctx.db.insert('learnMeasurementScoringSpecs', { ...base, ...capability, evidenceStatus, itemId: otherItemId, revision: 1, digest: `spec-${formLabel}`, payload: { kind: 'keyed', acceptedSets: [[STORAGE_CANARIES.key]], normalizationVersion: 'normalization.v1' }, referenceSolution: STORAGE_CANARIES.solution, scoringBinding })
    await ctx.db.patch(otherItemId, { scoringSpecId: otherSpecId, publicationValidationId: validationId, status: 'published' })
    const otherClaimId = await ctx.db.insert('learnMeasurementClaims', { ...base, ...capability, evidenceStatus, itemId: otherItemId, scoringSpecId: otherSpecId, order: 0, part: 'key', claim: STORAGE_CANARIES.key, claimDigest: `claim-${formLabel}`, revision: 1 })
    await ctx.db.insert('learnMeasurementSupports', { ...base, ...capability, evidenceStatus, claimId: otherClaimId, itemId: otherItemId, scoringSpecId: otherSpecId, sourceSnapshotId, sourceSnapshotRevision: 1, sourceRecordRevision: 1, sourceContentHash: 'source-hash', sourceRevision: 'source.r1', sourceExcerptId, excerptDigest: 'excerpt-hash', locatorDigest: STORAGE_CANARIES.locator, supportRevision: 1, supportDigest: `support-${formLabel}`, rightsStatus: 'permitted', accessStatus: 'available', conflictStatus: 'none', entailment: 'entailed', verifierVersion: 'verifier.v1', verifierModel: 'fixture-verifier' })
    otherForms.push({ ...itemPins, caseId: otherCaseId, itemId: otherItemId, formLabel, promptDigest: `prompt-${formLabel}`, scoringSpecId: otherSpecId, scoringSpecDigest: `spec-${formLabel}` })
  }
  const allocation = { kind: 'three_case' as const, order: 'ABC' as const, cold: itemPins, day7: otherForms[0]!, day30: otherForms[1]! }
  const allocatedItems = await Promise.all([allocation.cold, allocation.day7, allocation.day30].map(pin => ctx.db.get(pin.itemId)))
  const responseKind = allocatedItems[0]?.responseSpec.kind
  if (!responseKind || allocatedItems.some(item => item?.responseSpec.kind !== responseKind)) throw new Error('Allocated response kinds must match at admission')
  const assignmentId = await ctx.db.insert('learnMeasurementAssignments', { ...base, ...capability, evidenceStatus, assignmentKey: 'episode', epoch: 'fixture-epoch', baselineSha: 'a'.repeat(40), flow: 'v2_today', entryPoint: 'today', cohortVersion: 'cohort.v1', historyStatus: 'prospectively_unexposed', historyBasisVersion: 'history.v1', instrumentationEpoch: 'fixture-epoch', exclusionReasons: [], status: 'admitted', protocolStatus: 'frozen', responseKind, familyId, familyRevision: 1, allocation, randomizationSeed: STORAGE_CANARIES.seed, allocationVersion: 'allocation.v1', sequenceIndex: 0, protocolVersion: 'protocol.fixture', schedulingPolicyVersion: 'schedule.fixture', enrollmentAt: now, enrollmentTimezone: 'America/Toronto', anchorKind: 'sealed_cold', anchorEventId: null, anchorAt: null, windowPolicyDigest: 'window-hash', scoringBinding })
  const opportunityId = await ctx.db.insert('learnAssessmentOpportunities', { ...base, ...scope, evidenceStatus, delayedCheckId: 'fixture-opportunity', purpose: { kind: 'measurement_cold', assignmentId, protocolVersion: 'protocol.fixture' }, assessmentPins: { kind: 'measurement', itemPins }, scoringBinding, assignmentId, phase: 'ready', revision: 1, eligibilityPolicyVersion: 'eligibility.v1', operationalEligibility: 'eligible', dueAt: now, openAt: now, closeAt: now + 1000, checkSequence: 0, originalSlot: true })
  const exposureId = await ctx.db.insert('learnAssessmentExposures', { ...base, caseId, itemId, itemRevision: 1, familyId, formLabel: 'A', learningVoidId, blueprintRevisionId, objectiveId, studySessionId, assignmentId, assessmentOpportunityId: opportunityId, purpose: 'cold_measurement', status: 'granted', projectionDigest: 'prompt-hash', deliveryReceiptHash: 'receipt-hash', serverTime: now, policyVersion: 'disclosure.v1', provenanceVersion: 'grant.v1' })
  const slotId = await ctx.db.insert('learnResponseSlots', { ...base, ...scope, evidenceStatus, stage: 'teach_back', slotKey: 'teach-back', blockId: 'reflection', promptDigest: 'teach-back-hash', promptRevision: 1, responseFormatVersion: 'text.v1', deliveryExposureId: exposureId, revision: 1, status: 'open' })
  const receiptId = await ctx.db.insert('learnResponseCommandReceipts', { ...base, learningVoidId, idempotencyKeyHash: 'key-hash', requestDigest: 'request-hash', commandVersion: 'accept.v1', result: { kind: 'rejected', reasonCode: 'fixture_preparation' }, expiresAt: now + 90 * 86_400_000 })
  const assistanceSnapshot = { policyVersion: 'legacy-session-assistance.v1', state: 'unassisted' as const, assistanceRevision: 0, substantiveHintUsedAt: null, answerRevealedAt: null, priorExposure: 'prospectively_unexposed' as const, outsideHelp: 'unknown' as const, pasteObserved: 'unknown' as const, focusLossObserved: 'unknown' as const, instrumentationVersion: 'instrumentation.v1', instrumentationProvenance: 'fixture' }
  const validitySnapshot = { policyVersion: 'validity.v1', status: 'valid' as const, measurementEligible: true, masteryEligible: false, exclusionReasons: [] }
  const payload = { kind: 'text' as const, text: STORAGE_CANARIES.answer }
  const payloadDigest = await privacyDigest(payload)
  const submissionId = await ctx.db.insert('learnResponses', { ...base, ...scope, evidenceStatus, acceptedAt: now, payloadDigest, confidence: 3, assistanceSnapshot, validitySnapshot, bodyAvailability: 'available', currentEligibility: 'eligible', responseContractVersion: 'response.v1', disclosurePolicyVersion: 'disclosure.v1', receiptId, assessmentOpportunityId: opportunityId, assessmentPins: { kind: 'measurement', itemPins }, scoringBinding, deliveryGrantId: exposureId, baselineEpoch: 'fixture-epoch', flow: 'v2_today' })
  await ctx.db.patch(receiptId, { result: { kind: 'accepted', submissionId, acceptedAt: now }, expiresAt: undefined })
  await ctx.db.patch(opportunityId, { phase: 'submitted_sealed', deliveryGrantId: exposureId, submissionId })
  const bodyId = await ctx.db.insert('learnResponseBodies', { ...base, learningVoidId, submissionId, payload, payloadBytes: new TextEncoder().encode(JSON.stringify(payload)).byteLength, payloadDigest })
  const linkId = await ctx.db.insert('learnResponseEvidenceLinks', { ...base, evidenceStatus, submissionId, learningVoidId, aggregate: { learningVoidId }, dependency: { kind: 'snapshot', sourceSnapshotId, sourceSnapshotRevision: 1, sourceRecordRevision: 1, supportManifestDigest: 'support-hash' } })
  const integrityId = await ctx.db.insert('learnResponseIntegrityEvents', { ...base, learningVoidId, submissionId, sequence: 1, kind: 'evidence_unavailable', reasonCode: 'fixture_history', effectiveAt: now - 1, policyVersion: 'integrity.v1', sourceFactSequence: 1 })
  const executionId = await ctx.db.insert('learnScoringExecutions', { ...base, ...capability, evidenceStatus, assessmentOpportunityId: opportunityId, submissionId, jobId, dispatchOrdinal: 1, leaseIdentityHash: 'lease-hash', dispatchedAt: now, responseDigest: 'answer-hash', assessmentPins: { kind: 'measurement', itemPins }, scoringBinding, frozenConfiguration: { digest: 'config-digest', snapshot: STORAGE_CANARIES.configuration }, requestDigest: 'request-hash', requestBytes: 1, transportSettingsDigest: 'transport-hash', observedIdentity: { status: 'unknown', requestedScorerModel: 'fixture-model', returnedScorerModel: null, generationId: null, servingProvider: null, upstreamRequestId: null, endpoint: null, revision: null, fingerprint: null, observationSource: 'fixture', observationVersion: 'observation.v1', observedAt: now }, outcome: 'reconciliation_required', usage: null, integrityResult: 'identity_unknown' })
  const reportAssignmentSnapshot = { status: 'admitted' as const, protocolStatus: 'frozen' as const, responseKind, scorerConfiguration: await deriveLearnScorerConfiguration(scoringBinding), epoch: 'fixture-epoch', baselineSha: 'a'.repeat(40), cohortVersion: 'cohort.v1', flow: 'v2_today' as const, entryPoint: 'today', depth: 'working' as const, protocolVersion: 'protocol.fixture', enrollmentAt: now, timezone: 'America/Toronto', anchorAt: null, anchorKind: 'sealed_cold', historyStatus: 'prospectively_unexposed' as const, familyId, familyRevision: 1, familyValidationStatus: 'provisional_equivalent' as const, equivalenceVersion: 'equivalence.v1', allocationOrder: 'ABC' as const, assignedDay7: true, assignedDay30: true, sourceCoverage: 'unknown' as const }
  const factId = await ctx.db.insert('learnMeasurementReportFacts', { ...base, learningVoidId, sequence: 1, epoch: 'fixture-epoch', factVersion: LEARN_V2_MEASUREMENT_REPORT_SOURCE_VERSION, occurredAt: now, fact: { kind: 'enrollment', assignmentId, recordRevision: 1, status: 'admitted', snapshot: reportAssignmentSnapshot } })
  const watermarkId = await ctx.db.insert('learnMeasurementSourceWatermarks', { ...base, sequence: 1, sourceVersion: LEARN_V2_MEASUREMENT_REPORT_SOURCE_VERSION, dueWorkThrough: null, historyCoverage: 'unknown', updatedAt: now })
  const runId = await ctx.db.insert('learnMeasurementReportRuns', { ...base, cohortVersion: 'cohort.v1', epoch: 'fixture-epoch', protocolVersion: 'protocol.fixture', baselineSha: 'a'.repeat(40), reportVersion: LEARN_V2_MEASUREMENT_REPORT_VERSION, queryVersion: 'learn-v2.measurement-report-query.v1', adapterVersion: 'adapter.v1', codeVersion: 'fixture', rosterDigest: 'roster-hash', cutoff: now, enrollmentStartAt: now - 1000, enrollmentEndAt: now, status: 'sealed', inputDigest: 'input-hash', extractionStartedAt: now, extractionEndedAt: now, sourceCoverage: 'unknown', rowCount: 1, inputBytes: 1, bootstrapSeed: 'bootstrap-seed', bootstrapReplicates: 10000 })
  const reportKeys = await deriveLearnReportComputationKeys({ reportRunId: runId, ownerTokenIdentifier: userId, blueprintRevisionId, objectiveId })
  const rowId = await ctx.db.insert('learnMeasurementReportRows', { ...base, learningVoidId, reportRunId: runId, sequence: 1, sourceWatermark: 1, sourceVersion: LEARN_V2_MEASUREMENT_REPORT_SOURCE_VERSION, assignmentId, rowKind: 'episode', snapshot: { kind: 'episode', ...reportKeys, assignmentId, learningVoidId, blueprintRevisionId, objectiveId, horizonDays: 7, assignment: reportAssignmentSnapshot, clock: null, coldOpportunityId: opportunityId, originalOpportunityId: null, replacementOpportunityId: null, coldAcceptance: { submissionId, acceptedAt: now }, delayedAcceptance: null, cold: null, delayed: null, coldReplacement: null, replacementClock: null, replacementAcceptance: null, replacement: null, replacementPolicy: { kind: 'secondary_only' }, operationalEligibility: 'eligible', disposition: 'scoring_pending', reasonCodes: [], mixedFlow: false, treatmentEpochChanged: false }, facts: { disposition: 'scoring_pending', coldScorePercent: null, delayedScorePercent: null, claimKey: null, claimSequence: null, checkSequence: null, admitted: true, matured: false, valid: false } })
  const cellId = await ctx.db.insert('learnMeasurementReportCells', { ...base, reportRunId: runId, cellKey: 'vlg7', sequence: 1,
    reportVersion: LEARN_V2_MEASUREMENT_REPORT_VERSION, ...emptyMeasurementReportCell() })
  const viewerGrantId = await ctx.db.insert('learnMeasurementReportViewerGrants', { ...base, cohortVersion: 'cohort.v1', epoch: 'fixture-epoch', principalBindingVersion: 'binding.fixture', grantVersion: 'grant.v1', status: 'active', grantedAt: now, expiresAt: now + 1000 })
  const lineageFields = { ...base, evidenceStatus, lineageVersion: LEARN_ARTIFACT_LINEAGE_VERSION, classification: 'measurement' as const,
    authority: 'server_producer' as const, authorityVersion: 'producer.v1', revision: '1', payloadDigest: 'a'.repeat(64), manifestDigest: 'f'.repeat(64),
    artifact: { kind: 'measurement_item' as const, id: itemId }, originCount: 0, caseCount: 0, sourceCount: 0 }
  const originalLineageId = await ctx.db.insert('learnArtifactLineages', { ...lineageFields, key: 'whole', derivation: 'original' })
  const lineageId = await ctx.db.insert('learnArtifactLineages', { ...lineageFields, key: 'summary', derivation: 'derived', originCount: 1, caseCount: 1, sourceCount: 1 })
  const originId = await ctx.db.insert('learnArtifactLineageOrigins', { ...base, lineageId, originLineageId: originalLineageId,
    originRevision: '1', originPayloadDigest: 'a'.repeat(64), originManifestDigest: 'f'.repeat(64), classification: 'measurement', transformation: 'summary' })
  const artifactCaseId = await ctx.db.insert('learnArtifactCaseBindings', { ...base, lineageId, caseId,
    scenarioFingerprint: 'b'.repeat(64), solutionFingerprint: 'c'.repeat(64), identityPolicyVersion: 'identity.v1' })
  const artifactValidationId = await ctx.db.insert('learnArtifactValidations', { ...base, evidenceStatus, lineageId, payloadDigest: 'a'.repeat(64), manifestDigest: 'f'.repeat(64),
    decision: 'pass', comparedCatalogRevision: 1, coverage: 'complete', coverageWatermark: 'coverage', corpusDigest: 'd'.repeat(64),
    identityPolicyVersion: 'identity.v1', noveltyPolicyVersion: 'novelty.v1', validatorVersion: 'validator.v1', validatorModel: null, harnessArtifactDigest: 'e'.repeat(64) })
  await ctx.db.patch(lineageId, { validationId: artifactValidationId })
  const artifactSourceId = await ctx.db.insert('learnArtifactSourceLinks', { ...base, evidenceStatus, lineageId,
    dependency: { kind: 'snapshot', sourceSnapshotId, revision: 1, recordRevision: 1, contentHash: 'source-hash' } })
  const rows = {
    learnArtifactLineages: lineageId, learnArtifactLineageOrigins: originId, learnArtifactCaseBindings: artifactCaseId,
    learnArtifactValidations: artifactValidationId, learnArtifactSourceLinks: artifactSourceId,
    learnAssessmentCatalogs: catalogId, learnAssessmentCases: caseId, learnMeasurementFamilies: familyId, learnMeasurementItems: itemId,
    learnMeasurementScoringSpecs: scoringSpecId, learnMeasurementClaims: claimId, learnMeasurementSupports: supportId,
    learnMeasurementValidations: validationId, learnMeasurementAssignments: assignmentId, learnAssessmentOpportunities: opportunityId,
    learnAssessmentExposures: exposureId, learnResponseSlots: slotId, learnResponses: submissionId, learnResponseBodies: bodyId,
    learnResponseEvidenceLinks: linkId, learnResponseIntegrityEvents: integrityId, learnResponseCommandReceipts: receiptId,
    learnScoringExecutions: executionId, learnMeasurementReportFacts: factId, learnMeasurementSourceWatermarks: watermarkId,
    learnMeasurementReportRuns: runId, learnMeasurementReportRows: rowId, learnMeasurementReportCells: cellId, learnMeasurementReportViewerGrants: viewerGrantId,
  } satisfies { [Table in Exclude<LearnMeasurementCollection, `learnPostSeal${string}` | `learnMeasurementToday${string}` | 'learnMeasurementDueWork' | 'learnSeparationProofs' | 'learnPilotStimulusExposures'>]: Id<Table> }
  return { rows, folderId, documentId, learningVoidId, sourceIdentityId, sourceSnapshotId, sourceExcerptId, threadId, activityId,
    studySessionId, studyPlanId, studyPlanRevisionId, scope, itemPins, scoringBinding, assistanceSnapshot, validitySnapshot, base, reportKeys }
}

export async function seedSeparationProof(ctx: Pick<MutationCtx, 'db'>, f: Awaited<ReturnType<typeof seedMeasurementStorage>>) {
  const { learnArtifactLineages: lineageId, learnAssessmentCases: caseId, learnMeasurementFamilies: familyId,
    learnMeasurementItems: itemId, learnMeasurementScoringSpecs: scoringSpecId } = f.rows
  return await ctx.db.insert('learnSeparationProofs', { ...f.base, pilotSpaceId: f.learningVoidId, decision: 'pass', coverage: 'complete',
    policy: { policyVersion: 'policy.v1', extractorVersion: 'extractor.v1', thresholdVersion: 'threshold.v1',
      packVersion: 'pack.v1', teachingRendererVersion: 'renderer.v1' },
    teaching: { lineageId, artifactId: 'private-proof-artifact', artifactRevision: '1', payloadDigest: 'private-payload-pin',
      lineageManifestDigest: 'private-lineage-pin', teachingInventoryDigest: 'private-inventory-pin', sourceManifestDigest: 'private-source-pin' },
    check: { caseId, familyId, familyRevision: 1, itemId, itemRevision: 1, scoringSpecId, scoringSpecRevision: 1,
      promptDigest: 'private-prompt-pin', scoringDigest: 'private-scoring-pin', supportManifestDigest: 'private-support-pin',
      sourceDigest: 'private-source-pin', rendererVersion: 'renderer.v1' },
    inventory: { digest: 'private-inventory-pin', lineages: [lineageId], items: [itemId] },
    catalogRevision: 1, instrumentationEpoch: 'fixture-epoch', historyBasisVersion: 'history.v1', coverageWatermark: 'coverage' })
}

export async function seedCompleteMeasurementStorage(ctx: Pick<MutationCtx, 'db'>, userId: string) {
  const f = await seedMeasurementStorage(ctx, userId)
  const postSeal = await seedPostSealStorage(ctx, { base: f.base, learningVoidId: f.learningVoidId,
    assessmentOpportunityId: f.rows.learnAssessmentOpportunities, submissionId: f.rows.learnResponses,
    sourceSnapshotId: f.sourceSnapshotId, checkCaseId: f.itemPins.caseId, slotId: f.rows.learnResponseSlots })
  const dueWorkId = await ctx.db.insert('learnMeasurementDueWork', { ...f.base, learningVoidId: f.learningVoidId,
    assignmentId: f.rows.learnMeasurementAssignments, key: 'fixture', kind: 'assignment', state: 'pending',
    dueAt: f.base.createdAt, nextAttemptAt: f.base.createdAt, attempts: 0, generation: 0, updatedAt: f.base.createdAt })
  const proofId = await seedSeparationProof(ctx, f)
  const stimulusHash = await privacyDigest(['synthetic-pilot', userId])
  const stimulusId = await ctx.db.insert('learnPilotStimulusExposures', { userId, stimulusHash })
  const todayAuthorityId = await ctx.db.insert('learnMeasurementTodayAuthorities', { ...f.base, learningVoidId: f.learningVoidId,
    opportunityId: f.rows.learnAssessmentOpportunities, revision: 1, dependencyKeys: [f.sourceSnapshotId],
    studyPlanId: f.studyPlanId, activePlanRevisionId: f.studyPlanRevisionId, planDistance: 0 })
  const todayLedgerId = await ctx.db.insert('learnMeasurementTodayLedgers', { ...f.base, entries: [], revision: 0 })
  const todayWindowEventId = await ctx.db.insert('learnMeasurementTodayWindowEvents', { ...f.base, learningVoidId: f.learningVoidId,
    opportunityId: f.rows.learnAssessmentOpportunities, kind: 'interrupted', cause: 'authority', effectiveAt: f.base.createdAt })
  await ctx.db.patch(f.rows.learnMeasurementSourceWatermarks, { todayLedgerId })
  await ctx.db.patch(f.learningVoidId, { hasTodayAuthorities: true })
  const rows = { ...f.rows, learnSeparationProofs: proofId, learnPilotStimulusExposures: stimulusId, learnMeasurementDueWork: dueWorkId, learnPostSealTeachingSources: postSeal.teachingSourceId, learnPostSealPracticeBindings: postSeal.practiceBindingId,
    learnMeasurementTodayAuthorities: todayAuthorityId, learnMeasurementTodayLedgers: todayLedgerId, learnMeasurementTodayWindowEvents: todayWindowEventId,
    learnPostSealHelpReceipts: postSeal.helpReceiptId, learnPostSealSourceLinks: postSeal.sourceLinkIds[0]!,
  } satisfies { [Table in LearnMeasurementCollection]: Id<Table> }
  return { ...f, rows, postSeal }
}

// Independently audited personal-export contract for #516. The direct-page
// and decoded-ZIP tests assert exact fields against these metadata projections.
export const LINEAGE_EXPORT_FIELDS = {
  learnArtifactLineages: ['lineageVersion', 'classification', 'derivation', 'evidenceStatus', 'invalidatedAt'],
  learnArtifactLineageOrigins: ['transformation'],
  learnArtifactCaseBindings: [],
  learnArtifactValidations: ['decision', 'coverage', 'evidenceStatus', 'invalidatedAt'],
  learnArtifactSourceLinks: ['evidenceStatus', 'invalidatedAt'],
} as const

export async function canonicalizeMeasurementItemPins<
  TPin extends {
    itemId: Id<'learnMeasurementItems'>
    scoringSpecId: Id<'learnMeasurementScoringSpecs'>
    promptDigest: string
    scoringSpecDigest: string
    supportManifestDigest: string
  },
>(
  ctx: Pick<MutationCtx, 'db'>,
  userId: string,
  pin: TPin,
  overrides: {
    capability?: Partial<Pick<Doc<'learnMeasurementItems'>, 'learningVoidId' | 'blueprintRevisionId' | 'objectiveId' | 'blueprintRecordRevision' | 'assessmentContractVersion' | 'assessmentContractDigest' | 'depth'>>
    scoringBinding?: Doc<'learnMeasurementScoringSpecs'>['scoringBinding']
    responseSpec?: Doc<'learnMeasurementItems'>['responseSpec']
    payload?: Doc<'learnMeasurementScoringSpecs'>['payload']
  } = {},
): Promise<TPin> {
  const item = (await ctx.db.get(pin.itemId))!
  const spec = (await ctx.db.get(pin.scoringSpecId))!
  if (spec.evidenceStatus !== 'available') throw new Error('Expected available measurement scoring spec')
  const responseSpec = overrides.responseSpec ?? item.responseSpec
  const payload = overrides.payload ?? (
    spec.payload.kind === responseSpec.kind
      ? spec.payload
      : responseSpec.kind === 'bounded_rubric'
        ? {
            kind: 'bounded_rubric' as const,
            keyInsufficientReason: 'Reasoning required',
            criteria: [{ key: STORAGE_CANARIES.key, description: STORAGE_CANARIES.rubric, weightPercent: 100 }],
          }
        : spec.payload
  )
  const scoringBinding = overrides.scoringBinding ?? spec.scoringBinding
  const capability = overrides.capability ?? {}
  const promptDigest = await privacyDigest({
    prompt: item.prompt,
    declaredStimulus: item.declaredStimulus ?? null,
    responseSpec,
  })
  const scoringSpecDigest = await privacyDigest({
    payload,
    referenceSolution: spec.referenceSolution,
    derivation: spec.derivation,
    scoringBinding,
  })
  const claims = await ctx.db.query('learnMeasurementClaims')
    .withIndex('by_userId_and_itemId_and_order', q => q.eq('userId', userId).eq('itemId', item._id))
    .collect()
  const manifest = []
  for (const claim of claims) {
    const claimDigest = await privacyDigest(claim.claim ?? '')
    await ctx.db.patch(claim._id, { ...capability, claimDigest })
    const supports = await ctx.db.query('learnMeasurementSupports')
      .withIndex('by_userId_and_claimId', q => q.eq('userId', userId).eq('claimId', claim._id))
      .collect()
    const pinnedSupports = []
    for (const support of supports) {
      const excerpt = (await ctx.db.get(support.sourceExcerptId))!
      const excerptDigest = await privacyDigest(excerpt.excerpt)
      const locatorDigest = await privacyDigest(excerpt.locator)
      await ctx.db.patch(support._id, { ...capability, excerptDigest, locatorDigest })
      pinnedSupports.push(measurementSupportPins((await ctx.db.get(support._id))!))
    }
    manifest.push({
      order: claim.order,
      part: claim.part,
      claim: claim.claim,
      claimDigest,
      revision: claim.revision,
      supports: pinnedSupports,
    })
  }
  const supportManifestDigest = await privacyDigest(manifest)
  await ctx.db.patch(item._id, {
    ...capability,
    responseSpec,
    promptDigest,
    scoringSpecDigest,
    supportManifestDigest,
  })
  await ctx.db.patch(spec._id, {
    ...capability,
    payload,
    scoringBinding,
    digest: scoringSpecDigest,
  })
  return {
    ...pin,
    promptDigest,
    scoringSpecDigest,
    supportManifestDigest,
  }
}
