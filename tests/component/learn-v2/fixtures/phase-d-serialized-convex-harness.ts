import type { TestConvex } from 'convex-test'
import { api } from '../../../../convex/_generated/api'
import type { Id } from '../../../../convex/_generated/dataModel'
import type schema from '../../../../convex/schema'
import {
  LEARN_RICH_CONTENT_VERSION,
  type LearnRichContentBody,
} from '../../../../shared/learn-rich-content'
import {
  LEARN_V2_FORMATIVE_PRACTICE_VERSION,
  type LearnTeachingSurfaceRole,
  type LearnV2FormativeStage,
} from '../../../../shared/learn-v2-formative'
import { sha256LearnDigest } from '../../../../shared/learn-v2-learner-brief'
import { LEARN_MEASUREMENT_STORAGE_VERSION } from '../../../../shared/learn-v2-measurement-storage-manifest'
import {
  LEARN_V2_PROSE_COVERAGE_VERSION,
  LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION,
  LEARN_V2_SURFACE_REGISTRY,
  canonicalLearnV2SurfaceText,
  issueServerLearnV2CaseAlias,
  issueServerLearnV2SurfaceId,
  type LearnV2ComparisonGuideMetadata,
  type LearnV2FadedPracticeMetadata,
} from '../../../../shared/learn-v2-session-content'
import { computeScopedHistoryWatermarkForOwner } from '../../../../convex/lib/learnV2LearnerBrief'
import { normalizedInstructionalCaseFingerprints } from '../../../../convex/lib/learnV2ArtifactLineage'
import {
  MEASUREMENT_NOVELTY_VERSION,
  MEASUREMENT_PUBLICATION_VERSION,
  computeMeasurementCorpusDigest,
  measurementDigest,
  measurementItemAdapters,
} from '../../../../convex/lib/learnV2MeasurementItems'
import {
  computeLearnTeachingEpochDigest,
  LEARN_TEACHING_CONTRACTS,
  learnTeachingEpochSchema,
  type LearnTeachingEpoch,
} from '../../../../convex/lib/learnV2TeachingEpochContract'
import { LEARN_TEACHING_CONVEX_ADAPTER_VERSION } from '../../../../convex/lib/learnV2TeachingExecution'

export const D15_OWNER = {
  tokenIdentifier: 'https://auth.example.com|phase-d15-owner',
  name: 'Phase D15 Owner',
  email: 'phase-d15@example.com',
} as const

export const D15_BASE_NOW = Date.UTC(2026, 11, 8, 12, 0, 0)

export const D15_CANARIES = {
  retrievalGuide: 'd15-retrieval-guide-marker',
  predictionGuide: 'd15-prediction-guide-marker',
  explanationProse: 'd15-explanation-prose-marker',
  mermaidDesc: 'Collision boundary diagram showing impulse transfer between carts.',
  workedExample: 'd15-worked-example-marker',
  practiceFinalStep: 'd15-omitted-final-step-marker',
  practiceGuide: 'd15-practice-guide-marker',
  practiceGuideDiagramDesc: 'd15-gated-practice-guide-diagram-fallback-text',
  applicationPrompt: 'd15-application-prompt-marker',
  teachBackGuide: 'd15-teach-back-guide-marker',
  rubricCriterionCanary: 'd15-hidden-rubric-criterion',
} as const

export const D15_STANDARD_RUBRIC = {
  version: 'learn-v2.assessment.v1' as const,
  kind: 'bounded_rubric' as const,
  responseFormat: 'short_text' as const,
  instructions: `Compute momentum transfer and justify conservation (${D15_CANARIES.rubricCriterionCanary}).`,
  passingScorePercent: 80 as const,
  criteria: [
    { key: 'accuracy', description: `Applies conservation of linear momentum accurately (${D15_CANARIES.rubricCriterionCanary}).`, weightPercent: 60 },
    { key: 'application', description: 'Explains why external net force must vanish across the boundary.', weightPercent: 40 },
  ],
}

export function wireJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

export function buildD15FixtureEpoch(epochId = 'd15-test-epoch-v1'): LearnTeachingEpoch {
  const [contract] = LEARN_TEACHING_CONTRACTS
  const snapshot = {
    epochId,
    arm: 'treatment' as const,
    supportedContracts: [contract],
    convexAdapterVersion: LEARN_TEACHING_CONVEX_ADAPTER_VERSION,
    policies: {
      prerequisite: 'prerequisite.d15.v1',
      calibration: 'calibration.d15.v1',
      learnerBrief: 'learner-brief.d15.v1',
      practiceExposure: 'practice-exposure.d15.v1',
      candidateCoverage: 'candidate-coverage.d15.v1',
      generator: 'generator.d15.v1',
      verifier: 'verifier.d15.v1',
      content: 'content.d15.v1',
      sourceLineage: 'source-lineage.d15.v1',
      help: 'help.d15.v1',
      scheduling: 'scheduling.d15.v1',
      reflow: 'reflow.d15.v1',
      replacement: 'replacement.d15.v1',
      transition: 'transition.d15.v1',
      scorer: 'scorer.d15.v1',
      renderer: 'renderer.d15.v1',
    },
    measurementProtocol: null,
  }
  return learnTeachingEpochSchema.parse({
    ...snapshot,
    digest: computeLearnTeachingEpochDigest(snapshot),
  })
}

function makeMarkdownBody(source: string, claimOrders: number[]): LearnRichContentBody {
  return {
    version: LEARN_RICH_CONTENT_VERSION,
    segments: [{ kind: 'markdown', source, claimOrders }],
  }
}

function makeGuideMeta(essentialPoints: string[]): LearnV2ComparisonGuideMetadata {
  return {
    feedbackMode: 'reference_comparison',
    evaluationStatus: 'not_evaluated',
    essentialPoints,
  }
}

export type SeededD15Ids = {
  userId: Id<'users'>
  voidId: Id<'learningVoids'>
  blueprintRevisionId: Id<'learnBlueprintRevisions'>
  studyPlanId: Id<'studyPlans'>
  studyPlanRevisionId: Id<'studyPlanRevisions'>
  sessionId: Id<'studySessions'>
  contentId: Id<'sessionContent'>
  objectiveAId: Id<'learnObjectives'>
  targetObjectiveId: Id<'learnObjectives'>
  srcSnapshotA: Id<'learnSourceSnapshots'>
  srcSnapshotB: Id<'learnSourceSnapshots'>
  slotIds: Record<LearnV2FormativeStage, Id<'learnResponseSlots'>>
}

export async function seedD15PhaseDGraph(
  t: TestConvex<typeof schema>,
  options: {
    sessionStatus?: 'ready'
    now?: number
  } = {},
): Promise<SeededD15Ids> {
  const now = options.now ?? Date.now()

  return await t.run(async (ctx) => {
    const userId = await ctx.db.insert('users', {
      tokenIdentifier: D15_OWNER.tokenIdentifier,
      name: D15_OWNER.name,
      email: D15_OWNER.email,
      learnV2Entitlement: { enabled: true, updatedAt: now },
      learnAdaptiveExperienceEntitlement: { enabled: true, updatedAt: now },
    })

    const folderId = await ctx.db.insert('folders', {
      userId: D15_OWNER.tokenIdentifier,
      name: 'Phase D15 Physics Folder',
      documentCount: 2,
      updatedAt: now,
    })
    const hashA = 'a'.repeat(64)
    const hashB = 'b'.repeat(64)
    const docAId = await ctx.db.insert('documents', {
      userId: D15_OWNER.tokenIdentifier,
      folderId,
      filename: 'Impulse Notes.pdf',
      mimeType: 'application/pdf',
      fileSize: 2048,
      r2Key: 'docs/d15-impulse.pdf',
      status: 'success',
      contentHash: hashA,
      sourceRevision: `sha256:${hashA}`,
    })
    const docBId = await ctx.db.insert('documents', {
      userId: D15_OWNER.tokenIdentifier,
      folderId,
      filename: 'Momentum Conservation.pdf',
      mimeType: 'application/pdf',
      fileSize: 4096,
      r2Key: 'docs/d15-momentum.pdf',
      status: 'success',
      contentHash: hashB,
      sourceRevision: `sha256:${hashB}`,
    })

    const voidId = await ctx.db.insert('learningVoids', {
      userId: D15_OWNER.tokenIdentifier,
      folderId,
      title: 'Collision Mechanics Mission',
      status: 'active',
      revision: 3,
      hasProgressionRecords: true,
      replacementGuardRevision: 1,
      createdAt: now - 100_000,
      updatedAt: now - 10_000,
    })

    const blueprintId = await ctx.db.insert('learnBlueprints', {
      userId: D15_OWNER.tokenIdentifier,
      learningVoidId: voidId,
      revision: 1,
      createdAt: now - 90_000,
    })
    const blueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', {
      userId: D15_OWNER.tokenIdentifier,
      blueprintId,
      learningVoidId: voidId,
      revision: 1,
      recordRevision: 1,
      status: 'accepted',
      createdAt: now - 90_000,
      updatedAt: now - 90_000,
    })
    await ctx.db.patch(voidId, { activeBlueprintRevisionId: blueprintRevisionId })

    const objectiveAId = await ctx.db.insert('learnObjectives', {
      userId: D15_OWNER.tokenIdentifier,
      blueprintRevisionId,
      order: 0,
      title: 'Define linear impulse',
      capability: 'Relate force duration to change in momentum',
      depth: 'working',
      estimatedMinutes: 25,
      assessmentContract: D15_STANDARD_RUBRIC,
    })
    const targetObjectiveId = await ctx.db.insert('learnObjectives', {
      userId: D15_OWNER.tokenIdentifier,
      blueprintRevisionId,
      order: 1,
      title: 'Conserve linear momentum',
      capability: 'Apply momentum conservation across isolated collision boundaries',
      depth: 'working',
      estimatedMinutes: 30,
      assessmentContract: D15_STANDARD_RUBRIC,
    })

    const catalogId = await ctx.db.insert('learnAssessmentCatalogs', {
      userId: D15_OWNER.tokenIdentifier,
      storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
      catalogRevision: 1,
      historyCompleteness: 'prospective_complete',
      historyBasisVersion: 'learn-v2.history-basis.v1',
      historyCoverageWatermark: 'wm-d15-initial',
      instrumentationEpoch: 'epoch-2026-d15',
      measurementCapability: { enabled: false },
      createdAt: now - 95_000,
    })
    const catalog = (await ctx.db.get(catalogId))!

    const srcIdentityA = await ctx.db.insert('learnSourceIdentities', {
      userId: D15_OWNER.tokenIdentifier,
      learningVoidId: voidId,
      origin: 'folder_document',
      externalKey: 'd15-src-a',
      folderDocumentId: docAId,
      title: 'Impulse Notes',
    })
    const srcSnapshotA = await ctx.db.insert('learnSourceSnapshots', {
      userId: D15_OWNER.tokenIdentifier,
      sourceIdentityId: srcIdentityA,
      learningVoidId: voidId,
      blueprintRevisionId,
      revision: 1,
      recordRevision: 1,
      status: 'user_accepted',
      effectiveStatus: 'user_accepted',
      rightsStatus: 'permitted',
      conflictStatus: 'clear',
      objectKey: 'docs/d15-impulse.pdf',
      contentHash: hashA,
      sourceRevision: `sha256:${hashA}`,
      createdAt: now - 80_000,
    })
    const srcExcerptA = await ctx.db.insert('learnSourceExcerpts', {
      userId: D15_OWNER.tokenIdentifier,
      sourceSnapshotId: srcSnapshotA,
      locator: 'page:1',
      excerpt: 'Impulse equals net force multiplied by contact duration and equals the change in linear momentum.',
      rightsStatus: 'permitted',
    })
    await ctx.db.insert('learnObjectiveSources', {
      userId: D15_OWNER.tokenIdentifier,
      objectiveId: objectiveAId,
      sourceSnapshotId: srcSnapshotA,
      coverage: 'strong',
    })

    const srcIdentityB = await ctx.db.insert('learnSourceIdentities', {
      userId: D15_OWNER.tokenIdentifier,
      learningVoidId: voidId,
      origin: 'folder_document',
      externalKey: 'd15-src-b',
      folderDocumentId: docBId,
      title: 'Momentum Conservation',
    })
    const srcSnapshotB = await ctx.db.insert('learnSourceSnapshots', {
      userId: D15_OWNER.tokenIdentifier,
      sourceIdentityId: srcIdentityB,
      learningVoidId: voidId,
      blueprintRevisionId,
      revision: 1,
      recordRevision: 1,
      status: 'user_accepted',
      effectiveStatus: 'user_accepted',
      rightsStatus: 'permitted',
      conflictStatus: 'clear',
      objectKey: 'docs/d15-momentum.pdf',
      contentHash: hashB,
      sourceRevision: `sha256:${hashB}`,
      createdAt: now - 80_000,
    })
    const srcExcerptB = await ctx.db.insert('learnSourceExcerpts', {
      userId: D15_OWNER.tokenIdentifier,
      sourceSnapshotId: srcSnapshotB,
      locator: 'page:2',
      excerpt: 'In an isolated system with zero external net force, total linear momentum is conserved across collisions.',
      rightsStatus: 'permitted',
    })
    await ctx.db.insert('learnObjectiveSources', {
      userId: D15_OWNER.tokenIdentifier,
      objectiveId: targetObjectiveId,
      sourceSnapshotId: srcSnapshotB,
      coverage: 'strong',
    })

    const studyPlanId = await ctx.db.insert('studyPlans', {
      userId: D15_OWNER.tokenIdentifier,
      learningVoidId: voidId,
      revision: 1,
      createdAt: now - 70_000,
    })
    const studyPlanRevisionId = await ctx.db.insert('studyPlanRevisions', {
      userId: D15_OWNER.tokenIdentifier,
      studyPlanId,
      learningVoidId: voidId,
      blueprintRevisionId,
      blueprintRecordRevision: 1,
      revision: 1,
      recordRevision: 1,
      status: 'accepted',
      timezone: 'UTC',
      createdAt: now - 70_000,
      updatedAt: now - 70_000,
    })
    await ctx.db.patch(studyPlanId, { activeRevisionId: studyPlanRevisionId })

    const priorSessionId = await ctx.db.insert('studySessions', {
      userId: D15_OWNER.tokenIdentifier,
      studyPlanRevisionId,
      primaryObjectiveId: objectiveAId,
      status: 'completed',
      revision: 2,
      scheduledStartAt: now - 86_400_000,
      scheduledEndAt: now - 84_600_000,
      timezone: 'UTC',
    })
    const priorExposureId = await ctx.db.insert('learnAssessmentExposures', {
      userId: D15_OWNER.tokenIdentifier,
      storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
      createdAt: now - 85_000_000,
      serverTime: now - 85_000_000,
      learningVoidId: voidId,
      blueprintRevisionId,
      objectiveId: objectiveAId,
      studySessionId: priorSessionId,
      purpose: 'teaching',
      status: 'granted',
      projectionDigest: sha256LearnDigest('prior-a-teaching-d15'),
      deliveryReceiptHash: sha256LearnDigest('prior-a-receipt-d15'),
      policyVersion: 'learn-v2.teaching-delivery.v1',
      provenanceVersion: 'learn-v2.teaching-delivery.v1',
    })

    const sessionId = await ctx.db.insert('studySessions', {
      userId: D15_OWNER.tokenIdentifier,
      studyPlanRevisionId,
      primaryObjectiveId: targetObjectiveId,
      status: options.sessionStatus ?? 'ready',
      revision: 1,
      scheduledStartAt: now - 60_000,
      scheduledEndAt: now + 3_600_000,
      timezone: 'UTC',
      placementKind: 'learning',
      teachingPurpose: 'continuing_lesson',
      followUpReason: 'continuation',
      workloadTreatment: 'standard',
      effectiveDurationMinutes: 30,
      originalEstimatedMinutes: 30,
    })

    const watermark = await computeScopedHistoryWatermarkForOwner(ctx, D15_OWNER.tokenIdentifier, {
      learningVoidId: voidId,
      blueprintRevisionId,
      studyPlanRevisionId,
      studySessionId: sessionId,
      primaryObjectiveId: targetObjectiveId,
      retrievalObjectiveId: objectiveAId,
    })

    const briefSnapshotId = await ctx.db.insert('learnLearnerBriefSnapshots', {
      userId: D15_OWNER.tokenIdentifier,
      learningVoidId: voidId,
      blueprintRevisionId,
      blueprintRecordRevision: 1,
      studyPlanRevisionId,
      studySessionId: sessionId,
      primaryObjectiveId: targetObjectiveId,
      version: 'learn-v2.learner-brief.v1',
      asOfUtcMs: now - 20_000,
      recentWindowCutoffUtcMs: now - 7 * 86_400_000,
      purpose: 'continuing_lesson',
      followUpReason: 'continuation',
      workload: 'standard',
      effectiveScheduledMinutes: 30,
      retrievalStatus: 'selected',
      retrievalObjectiveId: objectiveAId,
      retrievalPriorExposureId: priorExposureId,
      staleContext: false,
      measurementContextWithheld: false,
      catalogRevision: watermark.catalogRevision,
      historyCoverageWatermark: watermark.historyCoverageWatermark,
      selectedPins: {
        sourceSnapshotPins: [
          {
            sourceSnapshotId: srcSnapshotB,
            sourceSnapshotRevision: 1,
            sourceRecordRevision: 1,
            excerptId: srcExcerptB,
            excerptDigest: sha256LearnDigest('excerpt-b-d15'),
          },
          {
            sourceSnapshotId: srcSnapshotA,
            sourceSnapshotRevision: 1,
            sourceRecordRevision: 1,
            excerptId: srcExcerptA,
            excerptDigest: sha256LearnDigest('excerpt-a-d15'),
          },
        ],
        observationSubmissionIds: [],
        priorContentPins: [],
        preferencePins: [],
        omissions: [],
      },
      policyVersions: {
        briefVersion: 'learn-v2.learner-brief.v1',
        generationPayloadVersion: 'learn-v2.generation-payload.v1',
        freshnessVersion: 'learn-v2.freshness.v1',
        reconciliationVersion: 'learn-v2.reconciliation.v1',
        misconceptionTaxonomyVersion: 'learn-adaptive.misconception-taxonomy.v1',
        richContentVersion: LEARN_RICH_CONTENT_VERSION,
      },
      commandIntentDigest: sha256LearnDigest(`cmd-${sessionId}`),
      briefDigest: sha256LearnDigest(`brief-${sessionId}`),
      executionInputDigest: sha256LearnDigest(`exec-${sessionId}`),
      status: 'consumed',
      createdAt: now - 20_000,
      updatedAt: now - 20_000,
    })

    const contentId = await ctx.db.insert('sessionContent', {
      userId: D15_OWNER.tokenIdentifier,
      studySessionId: sessionId,
      studyPlanRevisionId,
      blueprintRevisionId,
      objectiveId: targetObjectiveId,
      revision: 1,
      publicSourceAuditStatus: 'folder_only',
      status: 'published',
      contentVersion: LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION,
      proseCoverageVersion: LEARN_V2_PROSE_COVERAGE_VERSION,
      richContentVersion: LEARN_RICH_CONTENT_VERSION,
      briefSnapshotId,
      teachingAvailability: 't0_backed',
      assessmentEligibility: 'eligible_t0',
      retrievalApplicability: 'selected',
      inputDigest: sha256LearnDigest(`content-input-${sessionId}`),
      generatorVersion: 'learn-v2.session-content-generator.v2',
      providerModel: 'openai/gpt-4o-mini',
      assessmentRubricSnapshot: JSON.stringify(D15_STANDARD_RUBRIC),
      createdAt: now - 15_000,
      publishedAt: now - 15_000,
    })

    const claimSpecs: Array<{
      order: number
      claim: string
      group: 'primary' | 'retrieval'
      targetObjectiveId: Id<'learnObjectives'>
      snapshotId: Id<'learnSourceSnapshots'>
      excerptId: Id<'learnSourceExcerpts'>
    }> = [
      { order: 0, claim: 'Impulse equals net force multiplied by duration.', group: 'retrieval', targetObjectiveId: objectiveAId, snapshotId: srcSnapshotA, excerptId: srcExcerptA },
      { order: 1, claim: `Retrieval guide claim (${D15_CANARIES.retrievalGuide}).`, group: 'retrieval', targetObjectiveId: objectiveAId, snapshotId: srcSnapshotA, excerptId: srcExcerptA },
      { order: 2, claim: 'Isolated collision systems conserve total linear momentum.', group: 'primary', targetObjectiveId, snapshotId: srcSnapshotB, excerptId: srcExcerptB },
      { order: 3, claim: `Prediction guide claim (${D15_CANARIES.predictionGuide}).`, group: 'primary', targetObjectiveId, snapshotId: srcSnapshotB, excerptId: srcExcerptB },
      { order: 4, claim: 'Internal impulse pairs cancel across the collision boundary.', group: 'primary', targetObjectiveId, snapshotId: srcSnapshotB, excerptId: srcExcerptB },
      { order: 5, claim: 'Worked rail-cart collision applies momentum conservation to solve coupled speed.', group: 'primary', targetObjectiveId, snapshotId: srcSnapshotB, excerptId: srcExcerptB },
      { order: 6, claim: 'Faded practice conservation setup claim.', group: 'primary', targetObjectiveId, snapshotId: srcSnapshotB, excerptId: srcExcerptB },
      { order: 7, claim: `Practice guide hidden claim (${D15_CANARIES.practiceGuide}).`, group: 'primary', targetObjectiveId, snapshotId: srcSnapshotB, excerptId: srcExcerptB },
      { order: 8, claim: `Independent application hidden claim (${D15_CANARIES.applicationPrompt}).`, group: 'primary', targetObjectiveId, snapshotId: srcSnapshotB, excerptId: srcExcerptB },
      { order: 9, claim: 'Teach-back boundary condition prompt claim.', group: 'primary', targetObjectiveId, snapshotId: srcSnapshotB, excerptId: srcExcerptB },
      { order: 10, claim: `Teach-back guide hidden claim (${D15_CANARIES.teachBackGuide}).`, group: 'primary', targetObjectiveId, snapshotId: srcSnapshotB, excerptId: srcExcerptB },
    ]

    for (const spec of claimSpecs) {
      const claimId = await ctx.db.insert('sessionContentClaims', {
        userId: D15_OWNER.tokenIdentifier,
        sessionContentId: contentId,
        order: spec.order,
        claim: spec.claim,
        provenanceTier: 'T0_accepted_evidence',
        evidenceGroup: spec.group,
        targetObjectiveId: spec.targetObjectiveId,
        verifierVersion: 'learn-v2.entailment.v2',
        confidence: 0.95,
      })
      await ctx.db.insert('learnClaimSupports', {
        userId: D15_OWNER.tokenIdentifier,
        sessionContentClaimId: claimId,
        sourceSnapshotId: spec.snapshotId,
        sourceExcerptId: spec.excerptId,
        entailment: 'entailed',
        verifierVersion: 'learn-v2.entailment.v2',
        confidence: 0.95,
        conflictStatus: 'clear',
        evidenceStatus: 'evidence_available',
      })
    }

    const retrievalPromptBody = makeMarkdownBody('Recall how impulse connects force duration to momentum change.', [0])
    const retrievalGuideMeta = makeGuideMeta([D15_CANARIES.retrievalGuide])
    const retrievalGuideBody = makeMarkdownBody(`Retrieval guide: ${D15_CANARIES.retrievalGuide}`, [1])
    const predictionPromptBody = makeMarkdownBody('Predict whether total momentum changes during an isolated collision.', [2])
    const predictionGuideMeta = makeGuideMeta([D15_CANARIES.predictionGuide])
    const predictionGuideBody = makeMarkdownBody(`Prediction guide: ${D15_CANARIES.predictionGuide}`, [3])
    const explanationBody: LearnRichContentBody = {
      version: LEARN_RICH_CONTENT_VERSION,
      segments: [
        { kind: 'markdown', source: `Core mechanism: ${D15_CANARIES.explanationProse}`, claimOrders: [4] },
        {
          kind: 'mermaid',
          source: 'flowchart LR\n  A[Impulse] --> B[Momentum]',
          description: D15_CANARIES.mermaidDesc,
          claimOrders: [4],
        },
      ],
    }
    const workedExampleBody = makeMarkdownBody(`### Two rail carts\n\nWorked example: ${D15_CANARIES.workedExample}`, [5])
    const practiceFaded: LearnV2FadedPracticeMetadata = {
      totalSteps: 3,
      suppliedStepCount: 2,
      omittedStepIndexes: [2],
      finalStepSummary: D15_CANARIES.practiceFinalStep,
    }
    const practicePromptBody = makeMarkdownBody('### Asymmetric pucks\n\nPractice steps 1 and 2 given; complete Step 3 yourself.', [6])
    const practiceGuideMeta = makeGuideMeta([D15_CANARIES.practiceGuide])
    const practiceGuideBody: LearnRichContentBody = {
      version: LEARN_RICH_CONTENT_VERSION,
      segments: [
        { kind: 'markdown', source: `Practice guide: ${D15_CANARIES.practiceGuide} (${D15_CANARIES.practiceFinalStep})`, claimOrders: [7] },
        {
          kind: 'mermaid',
          source: 'flowchart LR\n  P1[Total initial momentum] --> P2[Divide by combined mass]',
          description: D15_CANARIES.practiceGuideDiagramDesc,
          claimOrders: [7],
        },
      ],
    }
    const applicationBody = makeMarkdownBody(`New unseen collision case: ${D15_CANARIES.applicationPrompt}`, [8])
    const teachBackPromptBody = makeMarkdownBody('Explain in your own words when momentum is conserved.', [9])
    const teachBackGuideMeta = makeGuideMeta([D15_CANARIES.teachBackGuide])
    const teachBackGuideBody = makeMarkdownBody(`Teach-back guide: ${D15_CANARIES.teachBackGuide}`, [10])

    const blockDefs: Array<{
      order: number
      kind: 'retrieval' | 'cold_attempt' | 'explanation' | 'worked_example' | 'faded_example' | 'independent_application' | 'confidence_teach_back'
      role: LearnTeachingSurfaceRole
      targetObjectiveId: Id<'learnObjectives'>
      body: LearnRichContentBody
      claimOrders: number[]
      guide?: LearnV2ComparisonGuideMetadata
      faded?: LearnV2FadedPracticeMetadata
    }> = [
      { order: 0, kind: 'retrieval', role: 'retrieval_prompt', targetObjectiveId: objectiveAId, body: retrievalPromptBody, claimOrders: [0] },
      { order: 1, kind: 'retrieval', role: 'retrieval_guide', targetObjectiveId: objectiveAId, body: retrievalGuideBody, claimOrders: [1], guide: retrievalGuideMeta },
      { order: 2, kind: 'cold_attempt', role: 'prediction_prompt', targetObjectiveId, body: predictionPromptBody, claimOrders: [2] },
      { order: 3, kind: 'cold_attempt', role: 'prediction_guide', targetObjectiveId, body: predictionGuideBody, claimOrders: [3], guide: predictionGuideMeta },
      { order: 4, kind: 'explanation', role: 'explanation_body', targetObjectiveId, body: explanationBody, claimOrders: [4] },
      { order: 5, kind: 'worked_example', role: 'worked_example_body', targetObjectiveId, body: workedExampleBody, claimOrders: [5] },
      { order: 6, kind: 'faded_example', role: 'practice_prompt', targetObjectiveId, body: practicePromptBody, claimOrders: [6], faded: practiceFaded },
      { order: 7, kind: 'faded_example', role: 'practice_guide', targetObjectiveId, body: practiceGuideBody, claimOrders: [7], guide: practiceGuideMeta, faded: practiceFaded },
      { order: 8, kind: 'independent_application', role: 'independent_application_prompt', targetObjectiveId, body: applicationBody, claimOrders: [8] },
      { order: 9, kind: 'confidence_teach_back', role: 'teach_back_prompt', targetObjectiveId, body: teachBackPromptBody, claimOrders: [9] },
      { order: 10, kind: 'confidence_teach_back', role: 'teach_back_guide', targetObjectiveId, body: teachBackGuideBody, claimOrders: [10], guide: teachBackGuideMeta },
    ]

    const practicePromptDigest = sha256LearnDigest(canonicalLearnV2SurfaceText(practicePromptBody, null))
    const serverCaseAliasByRole = new Map<LearnTeachingSurfaceRole, string>()
    for (const def of blockDefs) {
      const descriptor = LEARN_V2_SURFACE_REGISTRY[def.role]
      const canonicalText = canonicalLearnV2SurfaceText(def.body, def.guide ?? null)
      const canonicalDigest = sha256LearnDigest(canonicalText)
      const serverCaseAlias = issueServerLearnV2CaseAlias(def.role, canonicalDigest, practicePromptDigest)
      if (serverCaseAlias) serverCaseAliasByRole.set(def.role, serverCaseAlias)
      await ctx.db.insert('sessionContentBlocks', {
        userId: D15_OWNER.tokenIdentifier,
        sessionContentId: contentId,
        order: def.order,
        kind: def.kind,
        content: canonicalText,
        claimOrdersJson: JSON.stringify(def.claimOrders),
        surfaceId: issueServerLearnV2SurfaceId(def.role),
        surfaceRole: def.role,
        surfacePath: descriptor.path,
        targetObjectiveId: def.targetObjectiveId,
        caseRole: descriptor.caseRole,
        ...(serverCaseAlias ? { caseAlias: serverCaseAlias } : {}),
        releaseBoundary: descriptor.releaseBoundary,
        provenanceTier: 'T0_accepted_evidence',
        richBodyJson: JSON.stringify(def.body),
        canonicalTextDigest: canonicalDigest,
        ...(def.guide ? { feedbackMode: def.guide.feedbackMode, evaluationStatus: def.guide.evaluationStatus, bindingManifestJson: JSON.stringify({ comparisonGuide: def.guide }) } : {}),
        ...(def.faded ? { fadedPracticeJson: JSON.stringify(def.faded) } : {}),
      })
    }

    await ctx.db.insert('studySessionRetrievalObjectives', {
      userId: D15_OWNER.tokenIdentifier,
      studySessionId: sessionId,
      blueprintRevisionId,
      objectiveId: objectiveAId,
      order: 0,
      priorDeliveryExposureId: priorExposureId,
    })

    const slotIds = {} as Record<LearnV2FormativeStage, Id<'learnResponseSlots'>>
    const createSlot = async (
      stage: LearnV2FormativeStage,
      promptRole: LearnTeachingSurfaceRole,
      guideRole: LearnTeachingSurfaceRole,
      slotTargetObjectiveId: Id<'learnObjectives'>,
      promptBody: LearnRichContentBody,
      guideBody: LearnRichContentBody,
      guideMeta: LearnV2ComparisonGuideMetadata,
    ) => {
      const promptDigest = sha256LearnDigest(canonicalLearnV2SurfaceText(promptBody, null))
      const guideDigest = sha256LearnDigest(canonicalLearnV2SurfaceText(guideBody, guideMeta))
      const exposureId = await ctx.db.insert('learnAssessmentExposures', {
        userId: D15_OWNER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: now - 5_000,
        serverTime: now - 5_000,
        learningVoidId: voidId,
        blueprintRevisionId,
        objectiveId: slotTargetObjectiveId,
        studySessionId: sessionId,
        purpose: 'practice',
        status: 'granted',
        projectionDigest: promptDigest,
        deliveryReceiptHash: sha256LearnDigest(`slot-exp-${sessionId}-${stage}`),
        policyVersion: LEARN_V2_FORMATIVE_PRACTICE_VERSION,
        provenanceVersion: `learn-v2.formative.${stage}.v1`,
      })
      slotIds[stage] = await ctx.db.insert('learnResponseSlots', {
        userId: D15_OWNER.tokenIdentifier,
        storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
        createdAt: now - 5_000,
        evidenceStatus: 'available',
        scopeKind: 'v2',
        learningVoidId: voidId,
        blueprintRevisionId,
        objectiveId: slotTargetObjectiveId,
        blueprintRecordRevision: 1,
        assessmentContractVersion: D15_STANDARD_RUBRIC.version,
        assessmentContractDigest: sha256LearnDigest(D15_STANDARD_RUBRIC),
        depth: 'working',
        contextPins: {
          kind: 'session',
          studyPlanId,
          studyPlanRevisionId,
          planRevision: 1,
          planRecordRevision: 1,
          studySessionId: sessionId,
          sessionRevision: 1,
          sessionContentId: contentId,
          contentRevision: 1,
          contentInputDigest: sha256LearnDigest(`content-input-${sessionId}`),
          generatorVersion: 'learn-v2.session-content-generator.v2',
        },
        stage,
        slotKey: `formative:${sessionId}:${stage}`,
        blockId: issueServerLearnV2SurfaceId(promptRole),
        promptDigest,
        promptRevision: 1,
        responseFormatVersion: 'learn-v2.short-text.v1',
        deliveryExposureId: exposureId,
        revision: 1,
        status: 'open',
        confidenceRequested: false,
        targetObjectiveId: slotTargetObjectiveId,
        targetRole: stage === 'retrieval' ? 'prior_objective' : 'primary_objective',
        promptSurfaceRole: promptRole,
        guideSurfaceRole: guideRole,
        guideDigest,
        guideRevision: 1,
        feedbackMode: 'reference_comparison',
        evaluationStatus: 'not_evaluated',
        formativePolicyVersion: LEARN_V2_FORMATIVE_PRACTICE_VERSION,
      })
    }

    await createSlot('retrieval', 'retrieval_prompt', 'retrieval_guide', objectiveAId, retrievalPromptBody, retrievalGuideBody, retrievalGuideMeta)
    await createSlot('prediction', 'prediction_prompt', 'prediction_guide', targetObjectiveId, predictionPromptBody, predictionGuideBody, predictionGuideMeta)
    await createSlot('practice', 'practice_prompt', 'practice_guide', targetObjectiveId, practicePromptBody, practiceGuideBody, practiceGuideMeta)
    await createSlot('teach_back', 'teach_back_prompt', 'teach_back_guide', targetObjectiveId, teachBackPromptBody, teachBackGuideBody, teachBackGuideMeta)

    // Register instructional & novel application cases in learnAssessmentCases + learnMeasurementValidations
    const contractDigest = await measurementDigest(D15_STANDARD_RUBRIC)
    const workedCanonical = canonicalLearnV2SurfaceText(workedExampleBody, null)
    const appCanonical = canonicalLearnV2SurfaceText(applicationBody, null)
    const fpA = await normalizedInstructionalCaseFingerprints(workedCanonical, workedCanonical)
    const fpB = await normalizedInstructionalCaseFingerprints(appCanonical, appCanonical)
    const caseAId = await ctx.db.insert('learnAssessmentCases', {
      userId: D15_OWNER.tokenIdentifier,
      storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
      caseKey: serverCaseAliasByRole.get('worked_example_body')!,
      usageClass: 'unknown',
      scenarioFingerprint: fpA.scenarioFingerprint,
      solutionFingerprint: fpA.solutionFingerprint,
      identityPolicyVersion: 'learn-v2.case-identity.v1',
      createdAt: now - 12_000,
    })
    const caseBId = await ctx.db.insert('learnAssessmentCases', {
      userId: D15_OWNER.tokenIdentifier,
      storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
      caseKey: serverCaseAliasByRole.get('independent_application_prompt')!,
      usageClass: 'unknown',
      scenarioFingerprint: fpB.scenarioFingerprint,
      solutionFingerprint: fpB.solutionFingerprint,
      identityPolicyVersion: 'learn-v2.case-identity.v1',
      createdAt: now - 12_000,
    })
    const existingCases = await ctx.db.query('learnAssessmentCases')
      .withIndex('by_userId_and_pilotSpaceId', q => q.eq('userId', D15_OWNER.tokenIdentifier).eq('pilotSpaceId', undefined))
      .take(64)
    const corpusDigest = await computeMeasurementCorpusDigest(
      catalog,
      existingCases.map(row => (row._id === caseAId || row._id === caseBId) ? { ...row, usageClass: 'instructional' as const } : row),
    )
    const harnessArtifactDigest = await measurementDigest({
      policy: MEASUREMENT_NOVELTY_VERSION,
      corpus: corpusDigest,
    })
    const validationAId = await ctx.db.insert('learnMeasurementValidations', {
      userId: D15_OWNER.tokenIdentifier,
      storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
      learningVoidId: voidId,
      blueprintRevisionId,
      objectiveId: targetObjectiveId,
      blueprintRecordRevision: 1,
      assessmentContractVersion: D15_STANDARD_RUBRIC.version,
      assessmentContractDigest: contractDigest,
      depth: 'working',
      subject: { kind: 'case', caseId: caseAId },
      subjectRevision: 1,
      subjectDigest: await measurementDigest(fpA),
      check: 'same_case_novelty',
      decision: 'pass',
      reasonCode: 'instructional_holdout_checked',
      validatorVersion: measurementItemAdapters.version,
      validatorModel: null,
      promptVersion: MEASUREMENT_PUBLICATION_VERSION,
      harnessArtifactDigest,
      comparedCatalogRevision: catalog.catalogRevision,
      corpusDigest,
      coverageWatermark: catalog.historyCoverageWatermark,
      evidenceStatus: 'available',
      createdAt: now - 12_000,
    })
    await ctx.db.patch(caseAId, { identityValidationId: validationAId, usageClass: 'instructional' })

    const validationBId = await ctx.db.insert('learnMeasurementValidations', {
      userId: D15_OWNER.tokenIdentifier,
      storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
      learningVoidId: voidId,
      blueprintRevisionId,
      objectiveId: targetObjectiveId,
      blueprintRecordRevision: 1,
      assessmentContractVersion: D15_STANDARD_RUBRIC.version,
      assessmentContractDigest: contractDigest,
      depth: 'working',
      subject: { kind: 'case', caseId: caseBId },
      subjectRevision: 1,
      subjectDigest: await measurementDigest(fpB),
      check: 'same_case_novelty',
      decision: 'pass',
      reasonCode: 'instructional_holdout_checked',
      validatorVersion: measurementItemAdapters.version,
      validatorModel: null,
      promptVersion: MEASUREMENT_PUBLICATION_VERSION,
      harnessArtifactDigest,
      comparedCatalogRevision: catalog.catalogRevision,
      corpusDigest,
      coverageWatermark: catalog.historyCoverageWatermark,
      evidenceStatus: 'available',
      createdAt: now - 12_000,
    })
    await ctx.db.patch(caseBId, { identityValidationId: validationBId, usageClass: 'instructional' })

    const surfaceManifestDigest = sha256LearnDigest(`manifest-${contentId}`)
    const verifierRequestDigest = sha256LearnDigest(`ver-req-${contentId}`)
    const verifierResponseId = `ver-resp-${contentId}`
    const receiptBase = {
      version: LEARN_V2_PROSE_COVERAGE_VERSION,
      verifierVersion: LEARN_V2_PROSE_COVERAGE_VERSION,
      verifierModel: 'openrouter/anthropic/claude-d15-ver',
      verifierRequestDigest,
      verifierResponseId,
      verifiedAt: now - 14_000,
      entailmentPairCount: claimSpecs.length,
      surfaceVerdictCount: blockDefs.length,
      retrievalTargetVerified: true,
      remediationChangeVerified: false,
    }
    const validReceiptDigest = sha256LearnDigest({
      ...receiptBase,
      surfaceManifestDigest,
    })
    await ctx.db.patch(contentId, {
      surfaceManifestDigest,
      verifierRequestDigest,
      verificationReceipt: {
        ...receiptBase,
        receiptDigest: validReceiptDigest,
      },
    })

    const finalWatermark = await computeScopedHistoryWatermarkForOwner(ctx, D15_OWNER.tokenIdentifier, {
      learningVoidId: voidId,
      blueprintRevisionId,
      studyPlanRevisionId,
      studySessionId: sessionId,
      primaryObjectiveId: targetObjectiveId,
      retrievalObjectiveId: objectiveAId,
    })
    await ctx.db.patch(briefSnapshotId, {
      catalogRevision: finalWatermark.catalogRevision,
      historyCoverageWatermark: finalWatermark.historyCoverageWatermark,
    })

    return {
      userId,
      voidId,
      blueprintRevisionId,
      studyPlanId,
      studyPlanRevisionId,
      sessionId,
      contentId,
      objectiveAId,
      targetObjectiveId,
      srcSnapshotA,
      srcSnapshotB,
      slotIds,
    }
  })
}

export async function dispatchSerializedConvexCommand(
  owner: ReturnType<TestConvex<typeof schema>['withIdentity']>,
  ids: SeededD15Ids,
  cmd: string,
  payload: unknown,
  options: {
    host: 'today' | 'canvas'
    threadId?: Id<'learningThreads'>
    onProjection?: (serialized: unknown) => void
  },
): Promise<unknown> {
  const args = wireJson(payload ?? {})
  if (cmd === 'convex:mutation:learnV2SessionContent:startStudySession') {
    return wireJson(await owner.mutation(api.learnV2SessionContent.startStudySession, args as never))
  }
  if (cmd === 'convex:mutation:learnV2Responses:acceptResponse') {
    return wireJson(await owner.mutation(api.learnV2Responses.acceptResponse, args as never))
  }
  if (cmd === 'convex:mutation:learnV2Responses:deliverFormativeFeedback') {
    return wireJson(await owner.mutation(api.learnV2Responses.deliverFormativeFeedback, args as never))
  }
  if (cmd === 'convex:query:learnV2Responses:getResponseState') {
    return wireJson(await owner.query(api.learnV2Responses.getResponseState, args as never))
  }
  if (cmd === 'convex:mutation:learnV2Mastery:openIndependentApplication') {
    return wireJson(await owner.mutation(api.learnV2Mastery.openIndependentApplication, args as never))
  }
  if (cmd === 'convex:query:learnV2Mastery:getIndependentApplicationPrompt') {
    return wireJson(await owner.query(api.learnV2Mastery.getIndependentApplicationPrompt, args as never))
  }
  if (cmd === 'convex:mutation:learnV2Mastery:deliverOpportunityAssistance') {
    return wireJson(await owner.mutation(api.learnV2Mastery.deliverOpportunityAssistance, args as never))
  }
  if (cmd === 'convex:mutation:learnV2Mastery:acceptMasterySubmission') {
    return wireJson(await owner.mutation(api.learnV2Mastery.acceptMasterySubmission, args as never))
  }
  if (cmd === 'convex:action:learnV2Mastery:scoreMasterySubmission') {
    return wireJson(await owner.action(api.learnV2Mastery.scoreMasterySubmission, args as never))
  }
  if (cmd === 'convex:mutation:learnV2SessionContent:recordMeaningfulActivityStarted') {
    return wireJson(await owner.mutation(api.learnV2SessionContent.recordMeaningfulActivityStarted, args as never))
  }
  if (cmd === 'refreshQuery' || cmd === 'refreshProjection') {
    if (options.host === 'today') {
      const [candidateRaw, contentRaw] = await Promise.all([
        owner.query(api.learnV2Journey.getSessionCandidate, {
          learningVoidId: ids.voidId,
          studySessionId: ids.sessionId,
        }),
        owner.query(api.learnV2SessionContent.getSessionContent, {
          studySessionId: ids.sessionId,
        }),
      ])
      const candidateWire = wireJson(candidateRaw)
      const contentWire = wireJson(contentRaw)
      options.onProjection?.(candidateWire?.teachingProjection ?? (contentWire && 'teachingProjection' in contentWire ? contentWire.teachingProjection : null))
      return {
        __d15RefreshEnvelope: true,
        queryData: contentWire,
        propsPatch: {
          teachingProjection: candidateWire?.teachingProjection ?? null,
          ...(candidateWire
            ? {
                candidate: {
                  studySessionId: candidateWire.studySessionId,
                  status: candidateWire.status,
                  sessionRevision: candidateWire.sessionRevision,
                  contentRevision: candidateWire.content?.revision ?? 1,
                  planRecordRevision: candidateWire.plan.recordRevision,
                  blueprintRecordRevision: candidateWire.blueprint.recordRevision,
                  objectiveTitle: candidateWire.objective.title,
                  capability: candidateWire.objective.capability,
                  estimatedMinutes: candidateWire.objective.estimatedMinutes ?? 30,
                  scheduledStartAt: candidateWire.scheduledStartAt,
                  scheduledEndAt: candidateWire.scheduledEndAt,
                  timezone: candidateWire.timezone,
                  reason: 'due',
                  progress: { retained: 0, independent: 0, total: 1 },
                },
              }
            : {}),
        },
      }
    }
    if (options.threadId) {
      const canvasWire = wireJson(await owner.query(api.learnAdaptiveCanvas.getCanvas, {
        threadId: options.threadId,
      }))
      options.onProjection?.(canvasWire?.teachingProjection ?? null)
      return {
        __d15RefreshEnvelope: true,
        propsPatch: canvasWire ? { canvas: canvasWire, teachingProjection: canvasWire.teachingProjection ?? null } : {},
      }
    }
  }
  throw new Error(`Unhandled serialized Convex bridge command: ${cmd}`)
}
