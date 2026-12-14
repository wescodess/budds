import type { TestConvex } from 'convex-test'
import type { Id } from '../../convex/_generated/dataModel'
import type schema from '../../convex/schema'
import { LEARN_STANDARD_20_FORBIDDEN_KEYS } from '../../shared/learn-m2-tutor'
import {
  LEARN_V2_ASSESSMENT_V2_VERSION,
  LEARN_V2_MASTERY_LADDER_THRESHOLD_VERSION,
  LEARN_V2_MASTERY_LADDER_TRANSITION_VERSION,
} from '../../shared/learn-phase-e-capabilities'

/**
 * Exhaustive set of forbidden Learn Standard #20 serialized key names.
 * Includes every rubric, held-out assessment, answer key, scoring prompt,
 * pass threshold, essential marker, and provider-internal metadata key.
 */
export const LEARN_STANDARD_20_GUARD_FORBIDDEN_KEYS: ReadonlySet<string> = new Set([
  // Required core Learn Standard #20 keys:
  'assessmentContract',
  'assessmentRubricSnapshot',
  'rubricCriteria',
  'rubricSnapshot',
  'criteria',
  'answerKey',
  'expectedAnswer',
  'gradingCriteria',
  'heldOutPrompt',
  'scoringPrompt',
  'passThreshold',
  'essential',
  // Additional storage & projection privacy keys:
  'criterionResultsJson',
  'contentRevisionPinsJson',
  'feedbackProjectionJson',
  'privateLocator',
  'referenceSolution',
  // Full shared M2 tutor forbidden set:
  ...LEARN_STANDARD_20_FORBIDDEN_KEYS,
])

export interface LearnStandard20Canaries {
  contractInstructions: string
  contractCriterionKey: string
  contractCriterionDescription: string
  rubricSnapshotAnswerKey: string
  rubricSnapshotExpectedAnswer: string
  rubricSnapshotGradingCriteria: string
  rubricSnapshotScoringPrompt: string
  rubricSnapshotEssentialRule: string
  heldOutIndependentPrompt: string
  heldOutAssessmentPrompt: string
  heldOutRubricBlock: string
  heldOutAnswerKeyBlock: string
  attemptRawResponse: string
  attemptRubricSnapshot: string
  attemptCriterionResults: string
  attemptFeedbackProjection: string
  privateLocator: string
}

export function createLearnStandard20Canaries(tag = 'STD20'): Readonly<LearnStandard20Canaries> {
  return Object.freeze({
    contractInstructions: `${tag}_CONTRACT_INSTRUCTIONS_9011`,
    contractCriterionKey: `${tag}_CRITERION_KEY_9012`,
    contractCriterionDescription: `${tag}_CRITERION_DESC_9013`,
    rubricSnapshotAnswerKey: `${tag}_RUBRIC_ANSWER_KEY_9014`,
    rubricSnapshotExpectedAnswer: `${tag}_RUBRIC_EXPECTED_ANSWER_9015`,
    rubricSnapshotGradingCriteria: `${tag}_RUBRIC_GRADING_CRITERIA_9016`,
    rubricSnapshotScoringPrompt: `${tag}_RUBRIC_SCORING_PROMPT_9017`,
    rubricSnapshotEssentialRule: `${tag}_RUBRIC_ESSENTIAL_RULE_9018`,
    heldOutIndependentPrompt: `${tag}_HELD_OUT_INDEPENDENT_PROMPT_9019`,
    heldOutAssessmentPrompt: `${tag}_HELD_OUT_ASSESSMENT_PROMPT_9020`,
    heldOutRubricBlock: `${tag}_HELD_OUT_RUBRIC_BLOCK_9021`,
    heldOutAnswerKeyBlock: `${tag}_HELD_OUT_ANSWER_KEY_BLOCK_9022`,
    attemptRawResponse: `${tag}_ATTEMPT_RAW_RESPONSE_9023`,
    attemptRubricSnapshot: `${tag}_ATTEMPT_RUBRIC_SNAPSHOT_9024`,
    attemptCriterionResults: `${tag}_ATTEMPT_CRITERION_RESULTS_9025`,
    attemptFeedbackProjection: `${tag}_ATTEMPT_FEEDBACK_PROJECTION_9026`,
    privateLocator: `https://private.invalid/${tag.toLowerCase()}/secret-locator-9027`,
  })
}

export interface LearnStandard20LeakViolation {
  surface: string
  kind: 'forbidden_key' | 'canary_string'
  path: string
  detail: string
}

export interface AssertLearnStandard20CleanOptions {
  surface: string
  canaries: Readonly<Record<string, string>>
  forbiddenKeys?: ReadonlySet<string>
}

/**
 * Recursively inspects a wire-serialized DTO (including nested objects, arrays,
 * strings, and JSON-encoded string values) for any forbidden Learn Standard #20
 * key name or embedded canary substring.
 */
export function findLearnStandard20Violations(
  payload: unknown,
  options: AssertLearnStandard20CleanOptions,
): LearnStandard20LeakViolation[] {
  const forbiddenKeys = options.forbiddenKeys ?? LEARN_STANDARD_20_GUARD_FORBIDDEN_KEYS
  const canaryEntries = Object.entries(options.canaries)
    .filter(([, value]) => typeof value === 'string' && value.length > 0)
    .map(([name, value]) => [name, value, value.toLowerCase()] as const)

  const violations: LearnStandard20LeakViolation[] = []
  const serialized = payload === undefined ? null : JSON.parse(JSON.stringify(payload)) as unknown

  const inspect = (value: unknown, path: string, jsonDepth: number): void => {
    if (value === null || value === undefined) return
    if (typeof value === 'string') {
      const lowered = value.toLowerCase()
      for (const [canaryName, rawCanary, lowerCanary] of canaryEntries) {
        if (lowered.includes(lowerCanary)) {
          violations.push({
            surface: options.surface,
            kind: 'canary_string',
            path,
            detail: `Leaked Learn Standard #20 canary "${canaryName}" (${rawCanary})`,
          })
        }
      }
      // Also inspect JSON-encoded objects/arrays embedded in string DTO fields.
      if (jsonDepth < 2) {
        const trimmed = value.trim()
        if ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
          try {
            const parsed = JSON.parse(trimmed) as unknown
            if (parsed && typeof parsed === 'object') {
              inspect(parsed, `${path}<json>`, jsonDepth + 1)
            }
          }
          catch {
            // Non-JSON prose starting/ending with brackets is fine.
          }
        }
      }
      return
    }
    if (Array.isArray(value)) {
      for (let i = 0; i < value.length; i++) {
        inspect(value[i], `${path}[${i}]`, jsonDepth)
      }
      return
    }
    if (typeof value === 'object') {
      for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
        const nextPath = `${path}.${key}`
        if (forbiddenKeys.has(key)) {
          violations.push({
            surface: options.surface,
            kind: 'forbidden_key',
            path: nextPath,
            detail: `Forbidden Learn Standard #20 key "${key}" present in serialized payload`,
          })
        }
        inspect(child, nextPath, jsonDepth)
      }
    }
  }

  inspect(serialized, '$', 0)
  return violations
}

/**
 * Throws a detailed diagnostic listing every forbidden Learn Standard #20 key
 * or leaked canary found anywhere in the serialized DTO graph.
 */
export function assertSerializedLearnStandard20Clean(
  payload: unknown,
  options: AssertLearnStandard20CleanOptions,
): void {
  const violations = findLearnStandard20Violations(payload, options)
  if (violations.length > 0) {
    const summary = violations
      .map(v => `[${v.surface}] ${v.kind} at ${v.path}: ${v.detail}`)
      .join('\n')
    throw new Error(`Learn Standard #20 serialized allowlist violation(s):\n${summary}`)
  }
}

export interface SeededStandard20CanaryGraph {
  now: number
  userId: string
  canaries: Readonly<LearnStandard20Canaries>
  folderId: Id<'folders'>
  learningVoidId: Id<'learningVoids'>
  blueprintRevisionId: Id<'learnBlueprintRevisions'>
  objectiveId: Id<'learnObjectives'>
  studyPlanRevisionId: Id<'studyPlanRevisions'>
  activeSessionId: Id<'studySessions'>
  missedSessionId: Id<'studySessions'>
  sessionContentId: Id<'sessionContent'>
  folderSnapshotId: Id<'learnSourceSnapshots'>
}

const DEFAULT_TIME = Date.UTC(2026, 11, 14, 10, 0, 0)

/**
 * Seeds a complete M2 subject graph populated with distinct Learn Standard #20
 * canaries in `learnObjectives.assessmentContract`, `sessionContent.assessmentRubricSnapshot`,
 * held-out `sessionContentBlocks`, `masteryAttempts`, and `learnSourceSnapshots.privateLocator`,
 * plus realistic active/missed sessions and verified Mastery Ladder proof for M2 queries,
 * mutations, and exports.
 */
export async function seedLearnStandard20CanaryGraph(
  t: TestConvex<typeof schema>,
  owner: { tokenIdentifier: string, name?: string, email?: string },
  options: { now?: number, canaryTag?: string, title?: string } = {},
): Promise<SeededStandard20CanaryGraph> {
  const now = options.now ?? DEFAULT_TIME
  const userId = owner.tokenIdentifier
  const canaries = createLearnStandard20Canaries(options.canaryTag ?? 'STD20')
  const title = options.title ?? 'Organic Chemistry Mechanisms'

  return await t.run(async (ctx) => {
    const existingUser = await ctx.db
      .query('users')
      .withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId))
      .unique()
    if (!existingUser) {
      await ctx.db.insert('users', {
        tokenIdentifier: userId,
        name: owner.name ?? 'Standard 20 Owner',
        email: owner.email ?? 'std20-owner@example.com',
        learnV2Entitlement: { enabled: true, updatedAt: now },
      })
    }

    const folderId = await ctx.db.insert('folders', {
      userId,
      name: `${title} Folder`,
      documentCount: 1,
    })
    const documentId = await ctx.db.insert('documents', {
      userId,
      folderId,
      filename: 'mechanisms.txt',
      status: 'success',
      fileSize: 256,
      sourceType: 'file',
      contentHash: 'd'.repeat(64),
      sourceRevision: 'doc.r1',
    })
    const learningVoidId = await ctx.db.insert('learningVoids', {
      userId,
      folderId,
      title,
      status: 'active',
      revision: 1,
      createdAt: now,
      updatedAt: now,
    })
    const blueprintId = await ctx.db.insert('learnBlueprints', {
      userId,
      learningVoidId,
      revision: 1,
      createdAt: now,
    })
    const blueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', {
      userId,
      blueprintId,
      learningVoidId,
      revision: 1,
      recordRevision: 1,
      status: 'active',
      sourcePolicy: 'folder_only',
      createdAt: now,
      updatedAt: now,
    })
    await ctx.db.patch(learningVoidId, { activeBlueprintRevisionId: blueprintRevisionId })

    const objectiveId = await ctx.db.insert('learnObjectives', {
      userId,
      blueprintRevisionId,
      order: 0,
      stableKey: 'sn2-stereochemistry',
      title: 'SN2 Backside Attack and Inversion',
      capability: 'Predict stereochemical inversion in bimolecular nucleophilic substitution',
      depth: 'working',
      assessmentContract: {
        version: LEARN_V2_ASSESSMENT_V2_VERSION,
        kind: 'bounded_rubric',
        responseFormat: 'short_text',
        instructions: canaries.contractInstructions,
        passingScorePercent: 80,
        criteria: [
          {
            key: canaries.contractCriterionKey,
            description: canaries.contractCriterionDescription,
            weightPercent: 100,
          },
        ],
        essentialCriterionKeys: [canaries.contractCriterionKey],
      },
    })

    const sourceIdentityId = await ctx.db.insert('learnSourceIdentities', {
      userId,
      learningVoidId,
      origin: 'folder_document',
      externalKey: `doc:${String(documentId)}`,
      folderDocumentId: documentId,
      title: 'Organic Chemistry Lecture Notes',
      privateLocator: canaries.privateLocator,
    })
    const folderSnapshotId = await ctx.db.insert('learnSourceSnapshots', {
      userId,
      sourceIdentityId,
      learningVoidId,
      blueprintRevisionId,
      revision: 1,
      recordRevision: 1,
      status: 'user_accepted',
      effectiveStatus: 'user_accepted',
      contentHash: 'd'.repeat(64),
      sourceRevision: 'doc.r1',
      folderId,
      filename: 'mechanisms.txt',
      privateLocator: canaries.privateLocator,
      rightsStatus: 'permitted',
      conflictStatus: 'clear',
      createdAt: now,
      updatedAt: now,
    })
    const folderExcerptId = await ctx.db.insert('learnSourceExcerpts', {
      userId,
      sourceSnapshotId: folderSnapshotId,
      locator: 'p.4',
      privateLocator: canaries.privateLocator,
      excerpt: 'In an SN2 reaction, the nucleophile attacks 180 degrees opposite the leaving group.',
      rightsStatus: 'permitted',
    })
    await ctx.db.insert('learnObjectiveSources', {
      userId,
      objectiveId,
      sourceSnapshotId: folderSnapshotId,
      coverage: 'strong',
    })

    const studyPlanId = await ctx.db.insert('studyPlans', {
      userId,
      learningVoidId,
      revision: 1,
      createdAt: now,
    })
    const studyPlanRevisionId = await ctx.db.insert('studyPlanRevisions', {
      userId,
      studyPlanId,
      learningVoidId,
      revision: 1,
      recordRevision: 1,
      status: 'active',
      blueprintRevisionId,
      createdAt: now,
      updatedAt: now,
    })
    await ctx.db.patch(studyPlanId, { activeRevisionId: studyPlanRevisionId })

    const activeSessionId = await ctx.db.insert('studySessions', {
      userId,
      studyPlanRevisionId,
      primaryObjectiveId: objectiveId,
      status: 'in_progress',
      revision: 1,
      scheduledStartAt: now + 3_600_000,
      scheduledEndAt: now + 5_400_000,
      timezone: 'UTC',
      offsetMinutes: 0,
      placementKind: 'learning',
      effectiveDurationMinutes: 30,
    })

    const missedSessionId = await ctx.db.insert('studySessions', {
      userId,
      studyPlanRevisionId,
      primaryObjectiveId: objectiveId,
      status: 'missed',
      revision: 1,
      scheduledStartAt: now - 86_400_000,
      scheduledEndAt: now - 86_400_000 + 30 * 60_000,
      timezone: 'UTC',
      offsetMinutes: 0,
      placementKind: 'review',
      effectiveDurationMinutes: 30,
      missedAt: now - 82_800_000,
    })

    const sessionContentId = await ctx.db.insert('sessionContent', {
      userId,
      studySessionId: activeSessionId,
      studyPlanRevisionId,
      blueprintRevisionId,
      objectiveId,
      revision: 1,
      status: 'published',
      inputDigest: 'sha256:std20-input',
      candidateDigest: 'sha256:std20-candidate',
      publicSourceAuditStatus: 'folder_only',
      assessmentRubricSnapshot: JSON.stringify({
        rubricCriteria: [{ key: canaries.contractCriterionKey, essential: true, description: canaries.rubricSnapshotEssentialRule }],
        answerKey: canaries.rubricSnapshotAnswerKey,
        expectedAnswer: canaries.rubricSnapshotExpectedAnswer,
        gradingCriteria: canaries.rubricSnapshotGradingCriteria,
        scoringPrompt: canaries.rubricSnapshotScoringPrompt,
        passThreshold: 80,
      }),
      createdAt: now,
      publishedAt: now,
    })

    const claimId = await ctx.db.insert('sessionContentClaims', {
      userId,
      sessionContentId,
      order: 0,
      claim: 'Concerted backside attack produces Walden inversion at a stereocenter.',
      verifierVersion: 'verifier.v1',
      confidence: 0.98,
    })
    await ctx.db.insert('learnClaimSupports', {
      userId,
      sessionContentClaimId: claimId,
      sourceExcerptId: folderExcerptId,
      sourceSnapshotId: folderSnapshotId,
      entailment: 'entailed',
      conflictStatus: 'clear',
      evidenceStatus: 'evidence_available',
      verifierVersion: 'verifier.v1',
      confidence: 0.98,
    })

    // Safe teaching block + 4 held-out assessment/rubric blocks with distinct canaries.
    await ctx.db.insert('sessionContentBlocks', {
      userId,
      sessionContentId,
      order: 0,
      kind: 'concept_explanation',
      content: 'Concerted backside attack produces Walden inversion at a stereocenter.',
      releaseBoundary: 'immediate',
    })
    await ctx.db.insert('sessionContentBlocks', {
      userId,
      sessionContentId,
      order: 1,
      kind: 'independent_application_prompt',
      surfaceRole: 'independent_application_prompt',
      caseRole: 'independent_application_b',
      releaseBoundary: 'after_application_sealed_and_teach_back_response',
      content: canaries.heldOutIndependentPrompt,
    })
    await ctx.db.insert('sessionContentBlocks', {
      userId,
      sessionContentId,
      order: 2,
      kind: 'assessment_prompt',
      releaseBoundary: 'after_application_sealed_and_teach_back_response',
      content: canaries.heldOutAssessmentPrompt,
    })
    await ctx.db.insert('sessionContentBlocks', {
      userId,
      sessionContentId,
      order: 3,
      kind: 'rubric',
      content: canaries.heldOutRubricBlock,
    })
    await ctx.db.insert('sessionContentBlocks', {
      userId,
      sessionContentId,
      order: 4,
      kind: 'answer_key',
      content: canaries.heldOutAnswerKeyBlock,
    })

    // Ordinary formative attempt carrying misconception tag AND private rubric/response canaries.
    const passAt = now - 60_000
    await ctx.db.insert('masteryAttempts', {
      userId,
      blueprintRevisionId,
      objectiveId,
      studySessionId: activeSessionId,
      sessionContentId,
      kind: 'independent_application',
      attemptedAt: passAt,
      acceptedAt: passAt,
      idempotencyKey: 'std20-canary-attempt-1',
      serverScorePercent: 90,
      usedHint: false,
      usedReveal: false,
      allEssentialCriteriaMet: true,
      response: canaries.attemptRawResponse,
      rubricSnapshot: JSON.stringify({ answerKey: canaries.attemptRubricSnapshot }),
      criterionResultsJson: JSON.stringify({ criteria: [{ essential: true, note: canaries.attemptCriterionResults }] }),
      feedbackProjectionJson: JSON.stringify({ scoringPrompt: canaries.attemptFeedbackProjection }),
      misconceptionTagsJson: JSON.stringify(['sn1-vs-sn2-solvent-effect']),
      masteryStateBefore: 'guided',
      masteryStateAfter: 'independent',
      masteryTransitionReason: 'unassisted_pass_independent',
    })

    await ctx.db.insert('learnMasteryLadderRecords', {
      userId,
      scopeKey: `scope:${String(objectiveId)}`,
      learningVoidId,
      blueprintRevisionId,
      objectiveId,
      assessmentVersion: LEARN_V2_ASSESSMENT_V2_VERSION,
      thresholdPolicyVersion: LEARN_V2_MASTERY_LADDER_THRESHOLD_VERSION,
      transitionPolicyVersion: LEARN_V2_MASTERY_LADDER_TRANSITION_VERSION,
      rung: 'independent',
      liveReadiness: true,
      evidenceAvailability: 'available',
      proofSequenceEpoch: 1,
      recordRevision: 1,
      lastDecisionSequence: 2,
      independentBasis: [],
      independentAttainedAtUtcMs: passAt,
      retainedBasis: [],
      lastVerifiedResultAtUtcMs: passAt,
      createdAt: now,
      updatedAt: now,
    })

    return {
      now,
      userId,
      canaries,
      folderId,
      learningVoidId,
      blueprintRevisionId,
      objectiveId,
      studyPlanRevisionId,
      activeSessionId,
      missedSessionId,
      sessionContentId,
      folderSnapshotId,
    }
  })
}
