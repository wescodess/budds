/// <reference types="vite/client" />
import { convexTest, type TestConvex } from 'convex-test'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { api, internal } from './_generated/api'
import type { Id } from './_generated/dataModel'
import schema from './schema'
import { authorizeExport } from '../tests/fixtures/learn-v2-personal-export'
import { seedMeasurementStorage } from '../tests/fixtures/learn-v2-measurement-storage'
import { LEARN_M2_TUTOR_POLICY_VERSION } from '../shared/learn-m2-capabilities'
import { T2_REQUIRED_LABEL } from '../shared/learn-phase-g-discovery'
import { withdrawObservedPublicAccess } from './lib/learnPhaseGSourceAuthority'
import { LEARN_DELAYED_DELIVERY_VERSION } from './lib/learnV2SessionStates'

const m2Flags = vi.hoisted(() => ({
  enabled: true,
  actualHasM2: false,
  actualInSessionTutor: false,
}))

vi.mock('../shared/learn-m2-capabilities', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../shared/learn-m2-capabilities')>()
  m2Flags.actualHasM2 = actual.HAS_M2_DAILY_LOOP_CAPABILITIES
  m2Flags.actualInSessionTutor = actual.LEARN_M2_CAPABILITIES.inSessionTutor
  return {
    ...actual,
    get HAS_M2_DAILY_LOOP_CAPABILITIES() {
      return m2Flags.enabled
    },
    get LEARN_M2_CAPABILITIES() {
      return {
        dailyLoop: m2Flags.enabled,
        inSessionTutor: m2Flags.enabled,
      }
    },
    get LEARN_M2_DAILY_LOOP_CAPABILITIES() {
      return {
        dailyLoop: m2Flags.enabled,
        inSessionTutor: m2Flags.enabled,
      }
    },
  }
})

const modules = import.meta.glob('./**/*.ts')

const USER_A = {
  tokenIdentifier: 'https://auth.example.com|m2_tutor_a',
  name: 'Alice Tutor',
  email: 'alice.tutor@example.com',
}

const USER_B = {
  tokenIdentifier: 'https://auth.example.com|m2_tutor_b',
  name: 'Bob Tutor',
  email: 'bob.tutor@example.com',
}

const BASE_TIME = Date.UTC(2026, 11, 14, 10, 0, 0)

interface TestIdentity {
  tokenIdentifier: string
  name: string
  email?: string
}

async function seedOwnerUser(
  t: TestConvex<typeof schema>,
  identity: TestIdentity,
  options: { entitled?: boolean } = {},
) {
  const entitled = options.entitled ?? true
  await t.run(async (ctx) => {
    const existing = await ctx.db
      .query('users')
      .withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', identity.tokenIdentifier))
      .unique()
    if (!existing) {
      await ctx.db.insert('users', {
        tokenIdentifier: identity.tokenIdentifier,
        name: identity.name,
        email: identity.email,
        ...(entitled ? { learnV2Entitlement: { enabled: true, updatedAt: BASE_TIME } } : {}),
      })
    }
    else if (entitled && existing.learnV2Entitlement?.enabled !== true) {
      await ctx.db.patch(existing._id, {
        learnV2Entitlement: { enabled: true, updatedAt: BASE_TIME },
      })
    }
  })
}

async function seedTutorSessionFixture(
  t: TestConvex<typeof schema>,
  identity: TestIdentity,
  options: {
    title?: string
    withPublicWebSource?: boolean
    webUrl?: string
    secretCanary?: string
    sealedAssessmentPurpose?: 'retained_transfer' | 'measurement_cold' | 'measurement_delayed'
    schedulerVersion?: string
    createOwnerUser?: boolean
  } = {},
) {
  if (options.createOwnerUser !== false) {
    await seedOwnerUser(t, identity)
  }
  return await t.run(async (ctx) => {
    const userId = identity.tokenIdentifier
    const title = options.title ?? 'Microeconomics'
    const canary = options.secretCanary ?? 'CANARY_RUBRIC_9911'
    const folderId = await ctx.db.insert('folders', {
      userId,
      name: `${title} Folder`,
      documentCount: 1,
    })
    const documentId = await ctx.db.insert('documents', {
      userId,
      folderId,
      filename: 'supply-demand.txt',
      status: 'success',
      fileSize: 256,
      sourceType: 'file',
      contentHash: 'a'.repeat(64),
      sourceRevision: 'doc.r1',
    })
    const learningVoidId = await ctx.db.insert('learningVoids', {
      userId,
      folderId,
      title,
      status: 'active',
      revision: 1,
      createdAt: BASE_TIME,
      updatedAt: BASE_TIME,
    })
    const blueprintId = await ctx.db.insert('learnBlueprints', {
      userId,
      learningVoidId,
      revision: 1,
      createdAt: BASE_TIME,
    })
    const blueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', {
      userId,
      blueprintId,
      learningVoidId,
      revision: 1,
      recordRevision: 1,
      status: 'active',
      sourcePolicy: options.withPublicWebSource ? 'folder_plus_web' : 'folder_only',
      createdAt: BASE_TIME,
      updatedAt: BASE_TIME,
    })
    await ctx.db.patch(learningVoidId, { activeBlueprintRevisionId: blueprintRevisionId })

    const objectiveId = await ctx.db.insert('learnObjectives', {
      userId,
      blueprintRevisionId,
      order: 0,
      title: 'Supply and Demand Equilibrium',
      capability: 'Explain how shifts in supply or demand move market equilibrium',
      depth: 'working',
      assessmentContract: {
        version: 'learn-v2.assessment.v1',
        kind: 'bounded_rubric',
        responseFormat: 'short_text',
        instructions: `PRIVATE_GRADING_INSTRUCTIONS_${canary} must verify equilibrium reasoning.`,
        passingScorePercent: 80,
        criteria: [
          {
            key: `secret_criterion_${canary}`,
            description: `SECRET_CRITERION_DESC_${canary} checks price adjustment direction`,
            weightPercent: 100,
          },
        ],
      },
    })

    // Folder T0 source snapshot + excerpt.
    const folderSourceIdentityId = await ctx.db.insert('learnSourceIdentities', {
      userId,
      learningVoidId,
      origin: 'folder_document',
      externalKey: `doc:${documentId}`,
      folderDocumentId: documentId,
      title: 'Supply and Demand Notes',
    })
    const folderSnapshotId = await ctx.db.insert('learnSourceSnapshots', {
      userId,
      sourceIdentityId: folderSourceIdentityId,
      learningVoidId,
      blueprintRevisionId,
      revision: 1,
      recordRevision: 1,
      status: 'user_accepted',
      effectiveStatus: 'user_accepted',
      contentHash: 'a'.repeat(64),
      sourceRevision: 'doc.r1',
      folderId,
      filename: 'supply-demand.txt',
      rightsStatus: 'permitted',
      conflictStatus: 'clear',
      createdAt: BASE_TIME,
    })
    const folderExcerptId = await ctx.db.insert('learnSourceExcerpts', {
      userId,
      sourceSnapshotId: folderSnapshotId,
      locator: 'p.1',
      excerpt: 'When supply decreases while demand stays constant, the equilibrium price rises and quantity falls.',
      rightsStatus: 'permitted',
    })
    await ctx.db.insert('learnObjectiveSources', {
      userId,
      objectiveId,
      sourceSnapshotId: folderSnapshotId,
      coverage: 'strong',
    })

    // Optional public web T0 source snapshot + excerpt.
    let webSnapshotId: Id<'learnSourceSnapshots'> | undefined
    const webUrl = options.webUrl ?? 'https://openstax.example.org/books/economics/ch3'
    if (options.withPublicWebSource) {
      const webIdentityId = await ctx.db.insert('learnSourceIdentities', {
        userId,
        learningVoidId,
        origin: 'open_database',
        externalKey: webUrl,
        canonicalUrl: webUrl,
        publicLocator: webUrl,
        privateLocator: webUrl,
        title: 'OpenStax Economics Chapter 3',
      })
      webSnapshotId = await ctx.db.insert('learnSourceSnapshots', {
        userId,
        sourceIdentityId: webIdentityId,
        learningVoidId,
        blueprintRevisionId,
        revision: 1,
        recordRevision: 1,
        status: 'user_accepted',
        effectiveStatus: 'user_accepted',
        contentHash: 'b'.repeat(64),
        publicLocator: webUrl,
        privateLocator: webUrl,
        rightsStatus: 'permitted',
        rightsProvenance: 'link_license',
        conflictStatus: 'clear',
        trustClassification: 'untrusted_source_data',
        createdAt: BASE_TIME,
      })
      await ctx.db.insert('learnSourceExcerpts', {
        userId,
        sourceSnapshotId: webSnapshotId,
        locator: 'sec.3.1',
        privateLocator: webUrl,
        excerpt: 'A shortage occurs when price is below equilibrium, creating upward pressure on market price.',
        rightsStatus: 'permitted',
        trustClassification: 'untrusted_source_data',
      })
      await ctx.db.insert('learnObjectiveSources', {
        userId,
        objectiveId,
        sourceSnapshotId: webSnapshotId,
        coverage: 'strong',
      })
    }

    const studyPlanId = await ctx.db.insert('studyPlans', {
      userId,
      learningVoidId,
      revision: 1,
      createdAt: BASE_TIME,
    })
    const studyPlanRevisionId = await ctx.db.insert('studyPlanRevisions', {
      userId,
      studyPlanId,
      learningVoidId,
      revision: 1,
      recordRevision: 1,
      status: 'active',
      blueprintRevisionId,
      createdAt: BASE_TIME,
      updatedAt: BASE_TIME,
    })
    await ctx.db.patch(studyPlanId, { activeRevisionId: studyPlanRevisionId })

    const studySessionId = await ctx.db.insert('studySessions', {
      userId,
      studyPlanRevisionId,
      primaryObjectiveId: objectiveId,
      status: 'in_progress',
      revision: 1,
      scheduledStartAt: BASE_TIME,
      scheduledEndAt: BASE_TIME + 30 * 60_000,
      timezone: 'UTC',
      offsetMinutes: 0,
      placementKind: 'learning',
      effectiveDurationMinutes: 30,
      ...(options.sealedAssessmentPurpose ? { assessmentPurpose: options.sealedAssessmentPurpose } : {}),
      ...(options.schedulerVersion ? { schedulerVersion: options.schedulerVersion } : {}),
    })

    const sessionContentId = await ctx.db.insert('sessionContent', {
      userId,
      studySessionId,
      studyPlanRevisionId,
      blueprintRevisionId,
      objectiveId,
      revision: 1,
      status: 'published',
      inputDigest: 'sha256:input',
      candidateDigest: 'sha256:candidate',
      assessmentRubricSnapshot: JSON.stringify({
        version: 'learn-v2.assessment.v1',
        kind: 'bounded_rubric',
        responseFormat: 'short_text',
        instructions: `SESSION_RUBRIC_SECRET_${canary}`,
        passingScorePercent: 80,
        criteria: [
          { key: `session_secret_${canary}`, description: `SESSION_ANSWER_KEY_${canary}`, weightPercent: 100 },
        ],
      }),
      ...(webSnapshotId ? { publicSourceSnapshotIds: [webSnapshotId], publicSourceAuditStatus: 'web_tracked' as const } : {}),
      ...(options.sealedAssessmentPurpose ? { assessmentPurpose: options.sealedAssessmentPurpose } : {}),
      createdAt: BASE_TIME,
      publishedAt: BASE_TIME,
    })
    await ctx.db.insert('sessionContentBlocks', {
      userId,
      sessionContentId,
      order: 0,
      kind: 'concept_explanation',
      content: 'Market equilibrium occurs where quantity supplied equals quantity demanded.',
    })
    await ctx.db.insert('sessionContentBlocks', {
      userId,
      sessionContentId,
      order: 1,
      kind: 'independent_application_prompt',
      caseRole: 'independent_application_b',
      surfaceRole: 'independent_application_prompt',
      releaseBoundary: 'after_practice_response',
      content: `HELD_OUT_UNSEEN_PROMPT_${canary}: Calculate the exact shortage after a binding ceiling at price twelve.`,
    })

    // Seed a prior independent mastery attempt to prove tutor interactions NEVER mutate it.
    const priorAttemptId = await ctx.db.insert('masteryAttempts', {
      userId,
      blueprintRevisionId,
      objectiveId,
      studySessionId,
      sessionContentId,
      studyPlanRevisionId,
      kind: 'independent_application',
      attemptedAt: BASE_TIME - 60_000,
      idempotencyKey: `prior-independent-${studySessionId}`,
      serverScorePercent: 92,
      usedHint: false,
      usedReveal: false,
      result: 'passed',
    })

    return {
      folderId,
      documentId,
      learningVoidId,
      blueprintId,
      blueprintRevisionId,
      objectiveId,
      folderSnapshotId,
      folderExcerptId,
      webSnapshotId,
      webUrl,
      studyPlanId,
      studyPlanRevisionId,
      studySessionId,
      sessionContentId,
      priorAttemptId,
      canary,
    }
  })
}

async function drainAccountDeletion(t: TestConvex<typeof schema>, userId: string) {
  for (let batch = 0; batch < 120; batch++) {
    await t.mutation(internal.accountDeletion.runDeletionBatch, { userId })
    const state = await t.query(internal.accountDeletion.getDeletionTombstone, { userId })
    if (!state || state.phase === 'waitingExternal' || state.phase === 'complete') return
  }
  throw new Error('Account deletion did not finish bounded database phases')
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(BASE_TIME)
  m2Flags.enabled = true
  vi.stubEnv('LEARN_V2_ENABLED', 'true')
  vi.stubEnv('NUXT_BETTER_AUTH_SECRET', 'm2-tutor-export-secret')
})

afterEach(() => {
  m2Flags.enabled = true
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

describe('convex/learnM2Tutor — off-mode parity & access control (G-01 / G-04)', () => {
  test('ships default-off and all 3 registered endpoints return disabled envelope with zero reads and zero writes when off', async () => {
    expect(m2Flags.actualHasM2).toBe(false)
    expect(m2Flags.actualInSessionTutor).toBe(false)

    const t = convexTest(schema, modules)
    const fixture = await seedTutorSessionFixture(t, USER_A)
    m2Flags.enabled = false

    // Even unentitled or anonymous callers hit the off-mode gate first with zero DB work.
    const asAnon = t
    const asA = t.withIdentity(USER_A)
    const expected = {
      enabled: false,
      policyVersion: LEARN_M2_TUTOR_POLICY_VERSION,
      reason: 'm2_in_session_tutor_disabled',
    }

    expect(await asAnon.query(api.learnM2Tutor.getSessionTutorContext, { studySessionId: fixture.studySessionId })).toEqual(expected)
    expect(await asA.query(api.learnM2Tutor.getSessionTutorContext, { studySessionId: fixture.studySessionId })).toEqual(expected)
    expect(await asA.mutation(api.learnM2Tutor.recordTutorInteraction, {
      studySessionId: fixture.studySessionId,
      action: 'explain_simpler',
      provenanceTier: 'T0',
      tutorResponse: 'Should not write',
      pinnedSourceSnapshotIds: [fixture.folderSnapshotId],
    })).toEqual(expected)
    expect(await asA.mutation(api.learnM2Tutor.requestFreshIndependentProblem, {
      studySessionId: fixture.studySessionId,
    })).toEqual(expected)

    const rows = await t.run(ctx => ctx.db.query('learnSessionTutorTurns').collect())
    expect(rows).toHaveLength(0)
  })

  test('enforces requireLearnV2QueryAccess/MutationAccess and strict cross-user isolation', async () => {
    const t = convexTest(schema, modules)
    const fixtureA = await seedTutorSessionFixture(t, USER_A)
    await seedOwnerUser(t, USER_B, { entitled: true })
    const UNENTITLED = { tokenIdentifier: 'https://auth.example.com|m2_unentitled', name: 'No Access' }
    await seedOwnerUser(t, UNENTITLED, { entitled: false })

    const asUnentitled = t.withIdentity(UNENTITLED)
    const asB = t.withIdentity(USER_B)

    // Unentitled user is denied across all 3 endpoints.
    await expect(asUnentitled.query(api.learnM2Tutor.getSessionTutorContext, {
      studySessionId: fixtureA.studySessionId,
    })).rejects.toThrow(/Learn V2 access denied/i)
    await expect(asUnentitled.mutation(api.learnM2Tutor.recordTutorInteraction, {
      studySessionId: fixtureA.studySessionId,
      action: 'explain_simpler',
      provenanceTier: 'T0',
      tutorResponse: 'Blocked',
      pinnedSourceSnapshotIds: [fixtureA.folderSnapshotId],
    })).rejects.toThrow(/Learn V2 access denied/i)
    await expect(asUnentitled.mutation(api.learnM2Tutor.requestFreshIndependentProblem, {
      studySessionId: fixtureA.studySessionId,
    })).rejects.toThrow(/Learn V2 access denied/i)

    // Entitled User B cannot access User A's studySessionId.
    await expect(asB.query(api.learnM2Tutor.getSessionTutorContext, {
      studySessionId: fixtureA.studySessionId,
    })).rejects.toThrow(/Study session not found/i)
    await expect(asB.mutation(api.learnM2Tutor.recordTutorInteraction, {
      studySessionId: fixtureA.studySessionId,
      action: 'explain_simpler',
      provenanceTier: 'T0',
      tutorResponse: 'Cross user attempt',
      pinnedSourceSnapshotIds: [fixtureA.folderSnapshotId],
    })).rejects.toThrow(/Study session not found/i)
    await expect(asB.mutation(api.learnM2Tutor.requestFreshIndependentProblem, {
      studySessionId: fixtureA.studySessionId,
    })).rejects.toThrow(/Study session not found/i)
  })
})

describe('convex/learnM2Tutor — hint ladder, Mermaid, Learn #20, and fresh independent problem cycle', () => {
  test('enforces monotonic H1 -> H2 -> H3 -> H4 hint ladder, preserves prior independent attempts, and supports fresh problem reset with immutable audit history', async () => {
    const t = convexTest(schema, modules)
    const fixture = await seedTutorSessionFixture(t, USER_A)
    const asA = t.withIdentity(USER_A)

    // Initial context exposes safe objective + pinned source, zero rubrics/held-out prompts.
    const initial = await asA.query(api.learnM2Tutor.getSessionTutorContext, {
      studySessionId: fixture.studySessionId,
      includeGroundingExcerpts: true,
    })
    expect(initial.enabled).toBe(true)
    if (!initial.enabled) return
    expect(initial.state.attemptCycle).toBe(1)
    expect(initial.state.currentHintTier).toBe(0)
    expect(initial.assistedAttemptContaminated).toBe(false)
    expect(initial.freshProblemEligible).toBe(false)
    expect(initial.pinnedSources).toHaveLength(1)
    expect(JSON.stringify(initial)).not.toContain(fixture.canary)
    expect(JSON.stringify(initial)).not.toContain('assessmentContract')
    expect(JSON.stringify(initial)).not.toContain('assessmentRubricSnapshot')

    // Cannot request fresh independent problem before assisted help.
    await expect(asA.mutation(api.learnM2Tutor.requestFreshIndependentProblem, {
      studySessionId: fixture.studySessionId,
    })).rejects.toThrow(/prior assisted help/i)

    // Skipping directly to H2 or H4 fails closed.
    await expect(asA.mutation(api.learnM2Tutor.recordTutorInteraction, {
      studySessionId: fixture.studySessionId,
      action: 'progressive_hint',
      requestedHintTier: 2,
      provenanceTier: 'T0',
      tutorResponse: 'Skip attempt',
      pinnedSourceSnapshotIds: [fixture.folderSnapshotId],
    })).rejects.toThrow(/Cannot skip to H2_strategy/i)

    // H1 succeeds and marks assistedAttemptContaminated = true.
    const h1 = await asA.mutation(api.learnM2Tutor.recordTutorInteraction, {
      studySessionId: fixture.studySessionId,
      action: 'progressive_hint',
      requestedHintTier: 1,
      provenanceTier: 'T0',
      tutorResponse: 'What happens to quantity supplied when production costs increase?',
      pinnedSourceSnapshotIds: [fixture.folderSnapshotId],
      citedSourceSnapshotIds: [fixture.folderSnapshotId],
    })
    expect(h1.enabled).toBe(true)
    if (!h1.enabled) return
    expect(h1.state.currentHintTier).toBe(1)
    expect(h1.state.assistedAttemptContaminated).toBe(true)
    expect(h1.state.freshProblemEligible).toBe(true)
    expect(h1.turn.hintTierCode).toBe('H1_question')
    expect(h1.turn.awardsMastery).toBe(false)

    // Skipping from H1 directly to H3 is blocked.
    await expect(asA.mutation(api.learnM2Tutor.recordTutorInteraction, {
      studySessionId: fixture.studySessionId,
      action: 'progressive_hint',
      requestedHintTier: 3,
      provenanceTier: 'T0',
      tutorResponse: 'Skip to H3',
      pinnedSourceSnapshotIds: [fixture.folderSnapshotId],
    })).rejects.toThrow(/Cannot skip to H3_partial_example/i)

    // Advance H2 -> H3 -> H4 monotonically.
    const h2 = await asA.mutation(api.learnM2Tutor.recordTutorInteraction, {
      studySessionId: fixture.studySessionId,
      action: 'progressive_hint',
      requestedHintTier: 2,
      provenanceTier: 'T0',
      tutorResponse: 'Compare the old supply curve with the leftward shifted curve.',
      pinnedSourceSnapshotIds: [fixture.folderSnapshotId],
    })
    expect(h2.enabled && h2.state.currentHintTier).toBe(2)

    const h3 = await asA.mutation(api.learnM2Tutor.recordTutorInteraction, {
      studySessionId: fixture.studySessionId,
      action: 'progressive_hint',
      requestedHintTier: 3,
      provenanceTier: 'T0',
      tutorResponse: 'At the original price, quantity demanded now exceeds quantity supplied.',
      pinnedSourceSnapshotIds: [fixture.folderSnapshotId],
    })
    expect(h3.enabled && h3.state.currentHintTier).toBe(3)

    const h4 = await asA.mutation(api.learnM2Tutor.recordTutorInteraction, {
      studySessionId: fixture.studySessionId,
      action: 'progressive_hint',
      requestedHintTier: 4,
      provenanceTier: 'T0',
      tutorResponse: 'Because of the shortage, price rises until quantity demanded equals the lower quantity supplied.',
      pinnedSourceSnapshotIds: [fixture.folderSnapshotId],
    })
    expect(h4.enabled && h4.state.currentHintTier).toBe(4)

    // Verify prior independent masteryAttempt was NEVER mutated.
    const priorAttempt = await t.run(ctx => ctx.db.get(fixture.priorAttemptId))
    expect(priorAttempt?.usedHint).toBe(false)
    expect(priorAttempt?.usedReveal).toBe(false)
    expect(priorAttempt?.serverScorePercent).toBe(92)

    // Request fresh independent problem: advances attemptCycle to 2, resets hint tier to 0 for cycle 2, preserves cycle 1 audit history!
    const fresh = await asA.mutation(api.learnM2Tutor.requestFreshIndependentProblem, {
      studySessionId: fixture.studySessionId,
      pinnedSourceSnapshotIds: [fixture.folderSnapshotId],
    })
    expect(fresh.enabled).toBe(true)
    if (!fresh.enabled) return
    expect(fresh.previousAttemptCycle).toBe(1)
    expect(fresh.attemptCycle).toBe(2)
    expect(fresh.currentHintTier).toBe(0)
    expect(fresh.assistedAttemptContaminated).toBe(false)
    expect(fresh.freshProblemEligible).toBe(false)
    expect(fresh.handoffToken).toMatch(/^srv_fresh_problem_/u)

    // In cycle 2, hint ladder restarts from 0 (H2 is blocked until H1 is viewed again).
    await expect(asA.mutation(api.learnM2Tutor.recordTutorInteraction, {
      studySessionId: fixture.studySessionId,
      action: 'progressive_hint',
      requestedHintTier: 2,
      provenanceTier: 'T0',
      tutorResponse: 'Skip in cycle 2',
      pinnedSourceSnapshotIds: [fixture.folderSnapshotId],
    })).rejects.toThrow(/Cannot skip to H2_strategy/i)

    // Prior cycle 1 audit rows remain intact and immutable.
    const allTurns = await t.run(ctx =>
      ctx.db.query('learnSessionTutorTurns')
        .withIndex('by_userId_and_studySessionId_and_turnSequence', q =>
          q.eq('userId', USER_A.tokenIdentifier).eq('studySessionId', fixture.studySessionId))
        .collect(),
    )
    expect(allTurns).toHaveLength(5)
    expect(allTurns.filter(r => r.attemptCycle === 1 && r.assistedAttemptContaminated)).toHaveLength(4)
    expect(allTurns.filter(r => r.attemptCycle === 2 && r.action === 'fresh_independent_problem')).toHaveLength(1)
  })

  test('validates Mermaid diagrams on show_diagram, supports revise_before_answer, and blocks Learn Standard #20 leaks & locked assessments', async () => {
    const t = convexTest(schema, modules)
    const fixture = await seedTutorSessionFixture(t, USER_A)
    const asA = t.withIdentity(USER_A)

    // Unsafe Mermaid rejected before DB write.
    await expect(asA.mutation(api.learnM2Tutor.recordTutorInteraction, {
      studySessionId: fixture.studySessionId,
      action: 'show_diagram',
      provenanceTier: 'T2',
      t2TeachingUse: 'analogy',
      tutorResponse: 'Here is a diagram.',
      mermaidSource: 'flowchart TD\n  A[<script>alert(1)</script>] --> B[Price]',
      mermaidDescription: 'Unsafe script diagram',
      pinnedSourceSnapshotIds: [],
    })).rejects.toThrow(/Invalid Mermaid diagram/i)

    // Valid T2 Mermaid diagram accepted with required label and awardsMastery = false.
    const diagramTurn = await asA.mutation(api.learnM2Tutor.recordTutorInteraction, {
      studySessionId: fixture.studySessionId,
      action: 'show_diagram',
      provenanceTier: 'T2',
      t2TeachingUse: 'analogy',
      tutorResponse: 'Here is a visual map of the shift.',
      mermaidSource: 'flowchart LR\n  A[Higher Input Cost] --> B[Supply Shifts Left]\n  B --> C[Higher Equilibrium Price]',
      mermaidDescription: 'Higher input cost shifts supply left and raises equilibrium price.',
      pinnedSourceSnapshotIds: [],
    })
    expect(diagramTurn.enabled).toBe(true)
    if (diagramTurn.enabled) {
      expect(diagramTurn.turn.provenanceTier).toBe('T2')
      expect(diagramTurn.turn.provenanceLabel).toBe(T2_REQUIRED_LABEL)
      expect(diagramTurn.turn.awardsMastery).toBe(false)
      expect(diagramTurn.turn.mermaidSource).toContain('flowchart LR')
    }

    // revise_before_answer succeeds with draft and never leaks rubrics.
    const revise = await asA.mutation(api.learnM2Tutor.recordTutorInteraction, {
      studySessionId: fixture.studySessionId,
      action: 'revise_before_answer',
      provenanceTier: 'T0',
      learnerPrompt: 'I think price drops when supply decreases.',
      tutorResponse: 'Check what happens at the original price when fewer units are supplied than buyers want.',
      pinnedSourceSnapshotIds: [fixture.folderSnapshotId],
    })
    expect(revise.enabled && revise.turn.action).toBe('revise_before_answer')

    // Learn Standard #20 blocks any response echoing objective rubric criteria or held-out block prompt.
    await expect(asA.mutation(api.learnM2Tutor.recordTutorInteraction, {
      studySessionId: fixture.studySessionId,
      action: 'explain_simpler',
      provenanceTier: 'T0',
      tutorResponse: `Make sure you satisfy secret_criterion_${fixture.canary}.`,
      pinnedSourceSnapshotIds: [fixture.folderSnapshotId],
    })).rejects.toThrow(/Learn Standard #20/i)

    await expect(asA.mutation(api.learnM2Tutor.recordTutorInteraction, {
      studySessionId: fixture.studySessionId,
      action: 'explain_simpler',
      provenanceTier: 'T0',
      tutorResponse: `Practice this: HELD_OUT_UNSEEN_PROMPT_${fixture.canary}: Calculate the exact shortage after a binding ceiling at price twelve.`,
      pinnedSourceSnapshotIds: [fixture.folderSnapshotId],
    })).rejects.toThrow(/Learn Standard #20/i)

    // F1: Learn Standard #20 blocks stored rubric criteria inside revisionCheckpoints (never persisted or returned).
    await expect(asA.mutation(api.learnM2Tutor.recordTutorInteraction, {
      studySessionId: fixture.studySessionId,
      action: 'revise_before_answer',
      learnerPrompt: 'Price moves upward when quantity demanded exceeds supply.',
      provenanceTier: 'T0',
      tutorResponse: 'Good intuition — now check how the curves shift.',
      revisionCheckpoints: [
        `Ensure your explanation satisfies SECRET_CRITERION_DESC_${fixture.canary} checks price adjustment direction.`,
      ],
      pinnedSourceSnapshotIds: [fixture.folderSnapshotId],
    })).rejects.toThrow(/Learn Standard #20/i)

    // F1: Held-out assessment prompt embedded inside revisionCheckpoints is also blocked fail-closed.
    await expect(asA.mutation(api.learnM2Tutor.recordTutorInteraction, {
      studySessionId: fixture.studySessionId,
      action: 'revise_before_answer',
      learnerPrompt: 'Price moves upward when quantity demanded exceeds supply.',
      provenanceTier: 'T0',
      tutorResponse: 'Re-read your reasoning before committing.',
      revisionCheckpoints: [
        `Compare with HELD_OUT_UNSEEN_PROMPT_${fixture.canary}: Calculate the exact shortage after a binding ceiling at price twelve.`,
      ],
      pinnedSourceSnapshotIds: [fixture.folderSnapshotId],
    })).rejects.toThrow(/Learn Standard #20/i)

    // Locked / held-out assessment session strictly refuses hint/tutor disclosure and fresh reset.
    const locked = await seedTutorSessionFixture(t, USER_A, {
      title: 'Retained Transfer Exam',
      sealedAssessmentPurpose: 'retained_transfer',
      schedulerVersion: LEARN_DELAYED_DELIVERY_VERSION,
    })
    const lockedCtx = await asA.query(api.learnM2Tutor.getSessionTutorContext, {
      studySessionId: locked.studySessionId,
    })
    expect(lockedCtx.enabled && lockedCtx.sealedAssessmentLocked).toBe(true)

    await expect(asA.mutation(api.learnM2Tutor.recordTutorInteraction, {
      studySessionId: locked.studySessionId,
      action: 'progressive_hint',
      requestedHintTier: 1,
      provenanceTier: 'T0',
      tutorResponse: 'Blocked hint',
      pinnedSourceSnapshotIds: [locked.folderSnapshotId],
    })).rejects.toThrow(/locked or held-out assessment/i)
  })
})

describe('convex/learnM2Tutor — live canonical withdrawal (G-01) & bounded-scan index correctness (G-08)', () => {
  test('enforces live canonical rights-withdrawal fail-closed on BOTH pinned sourceSnapshotIds AND submission-linked learnResponseEvidenceLinks regardless of Phase G flags', async () => {
    const t = convexTest(schema, modules)
    const fixture = await seedTutorSessionFixture(t, USER_A, {
      withPublicWebSource: true,
      webUrl: 'https://oer.example.org/econ/equilibrium',
    })
    const asA = t.withIdentity(USER_A)

    // Before withdrawal, web source is clean and included in context + accepted by mutation.
    const beforeCtx = await asA.query(api.learnM2Tutor.getSessionTutorContext, {
      studySessionId: fixture.studySessionId,
      includeGroundingExcerpts: true,
    })
    expect(beforeCtx.enabled).toBe(true)
    if (!beforeCtx.enabled) return
    expect(beforeCtx.pinnedSourceSnapshotIds).toContain(fixture.webSnapshotId)
    expect(beforeCtx.omittedWithdrawnSourceCount).toBe(0)

    const recordedBefore = await asA.mutation(api.learnM2Tutor.recordTutorInteraction, {
      studySessionId: fixture.studySessionId,
      action: 'explain_simpler',
      provenanceTier: 'T0',
      tutorResponse: 'Grounded in the OpenStax equilibrium chapter.',
      pinnedSourceSnapshotIds: [fixture.webSnapshotId!],
      citedSourceSnapshotIds: [fixture.webSnapshotId!],
    })
    expect(recordedBefore.enabled).toBe(true)

    // Link a learnResponses + learnResponseEvidenceLinks row to the web snapshot.
    const submissionId = await t.run(async (ctx) => {
      const m = await seedMeasurementStorage(ctx, USER_A.tokenIdentifier)
      const responseRow = (await ctx.db.get(m.rows.learnResponses))!
      const { _id, _creationTime, ...rest } = responseRow
      if (!('contextPins' in rest) || rest.contextPins.kind !== 'session') {
        throw new Error('Expected session-scoped learnResponses fixture row')
      }
      const linkedResponseId = await ctx.db.insert('learnResponses', {
        ...rest,
        learningVoidId: fixture.learningVoidId,
        blueprintRevisionId: fixture.blueprintRevisionId,
        objectiveId: fixture.objectiveId,
        contextPins: {
          ...rest.contextPins,
          studyPlanId: fixture.studyPlanId,
          studyPlanRevisionId: fixture.studyPlanRevisionId,
          studySessionId: fixture.studySessionId,
          sessionContentId: fixture.sessionContentId,
        },
      })
      await ctx.db.insert('learnResponseEvidenceLinks', {
        storageVersion: 'learn-v2.measurement-storage.v1',
        userId: USER_A.tokenIdentifier,
        submissionId: linkedResponseId,
        learningVoidId: fixture.learningVoidId,
        aggregate: { learningVoidId: fixture.learningVoidId },
        dependency: {
          kind: 'snapshot',
          sourceSnapshotId: fixture.webSnapshotId!,
          sourceSnapshotRevision: 1,
          sourceRecordRevision: 1,
          supportManifestDigest: 'sha256:manifest',
        },
        evidenceStatus: 'available',
        createdAt: BASE_TIME,
      })
      return linkedResponseId
    })

    // Canonically withdraw the public web URL via Budds' canonical authority engine (Phase G flags remain OFF!).
    await t.run(async (ctx) => {
      await withdrawObservedPublicAccess(ctx, {
        urls: [fixture.webUrl],
        reason: 'noarchive',
        now: BASE_TIME + 5_000,
      })
    })

    // 1. getSessionTutorContext omits withdrawn web source fail-closed, flags submissionEvidenceWithdrawn, and redacts historical turn citing it.
    const afterCtx = await asA.query(api.learnM2Tutor.getSessionTutorContext, {
      studySessionId: fixture.studySessionId,
      submissionId,
      includeGroundingExcerpts: true,
    })
    expect(afterCtx.enabled).toBe(true)
    if (!afterCtx.enabled) return
    expect(afterCtx.pinnedSourceSnapshotIds).not.toContain(fixture.webSnapshotId)
    expect(afterCtx.omittedWithdrawnSourceCount).toBeGreaterThanOrEqual(1)
    expect(afterCtx.submissionEvidenceWithdrawn).toBe(true)
    expect(afterCtx.recentTurns[0]?.sourceWithdrawnRedacted).toBe(true)
    expect(afterCtx.recentTurns[0]?.tutorResponse).toBe('[Redacted: source withdrawn]')

    // 2. recordTutorInteraction with withdrawn pinnedSourceSnapshotId fails closed.
    await expect(asA.mutation(api.learnM2Tutor.recordTutorInteraction, {
      studySessionId: fixture.studySessionId,
      action: 'explain_simpler',
      provenanceTier: 'T0',
      tutorResponse: 'Trying to cite withdrawn source',
      pinnedSourceSnapshotIds: [fixture.webSnapshotId!],
    })).rejects.toThrow(/withdrawn or unavailable/i)

    // 3. Even citing ONLY the clean folder snapshot fails closed when submission-linked learnResponseEvidenceLinks points to withdrawn web snapshot!
    await expect(asA.mutation(api.learnM2Tutor.recordTutorInteraction, {
      studySessionId: fixture.studySessionId,
      action: 'explain_simpler',
      provenanceTier: 'T0',
      tutorResponse: 'Trying to bypass submission evidence link withdrawal',
      pinnedSourceSnapshotIds: [fixture.folderSnapshotId],
      submissionId,
    })).rejects.toThrow(/Submission-linked source evidence has been withdrawn/i)
  })

  test('F2: canonical withdrawal suppresses derived safeLessonHighlights from getSessionTutorContext after checking complete lesson dependencies', async () => {
    const t = convexTest(schema, modules)
    const fixture = await seedTutorSessionFixture(t, USER_A, {
      withPublicWebSource: true,
      webUrl: 'https://oer.example.org/econ/lesson-highlights-withdrawal',
    })
    const asA = t.withIdentity(USER_A)

    // Before canonical withdrawal: lesson highlights are projected AND the backing web source is preserved in pinnedSourceSnapshotIds.
    const beforeCtx = await asA.query(api.learnM2Tutor.getSessionTutorContext, {
      studySessionId: fixture.studySessionId,
      includeGroundingExcerpts: true,
    })
    expect(beforeCtx.enabled).toBe(true)
    if (!beforeCtx.enabled) return
    expect(beforeCtx.safeLessonHighlights).toContain(
      'Market equilibrium occurs where quantity supplied equals quantity demanded.',
    )
    expect(beforeCtx.pinnedSourceSnapshotIds).toContain(fixture.webSnapshotId)

    // Canonically withdraw the backing web source.
    await t.run(async (ctx) => {
      await withdrawObservedPublicAccess(ctx, {
        urls: [fixture.webUrl],
        reason: 'robots_denied',
        now: BASE_TIME + 5_000,
      })
    })

    // After canonical withdrawal: both pinnedSources AND derived safeLessonHighlights are suppressed fail-closed.
    const afterCtx = await asA.query(api.learnM2Tutor.getSessionTutorContext, {
      studySessionId: fixture.studySessionId,
      includeGroundingExcerpts: true,
    })
    expect(afterCtx.enabled).toBe(true)
    if (!afterCtx.enabled) return
    expect(afterCtx.pinnedSourceSnapshotIds).not.toContain(fixture.webSnapshotId)
    expect(afterCtx.safeLessonHighlights).toEqual([])
  })

  test('F3: withdrawing a submission-linked source redacts BOTH live getSessionTutorContext turn history AND rollback dataExport.ts even when turn pinned only clean folder sources', async () => {
    const t = convexTest(schema, modules)
    const fixture = await seedTutorSessionFixture(t, USER_A, {
      withPublicWebSource: true,
      webUrl: 'https://oer.example.org/econ/submission-history-redaction',
    })
    const asA = t.withIdentity(USER_A)

    // Create a clean submission linked to the web source BEFORE withdrawal.
    const submissionId = await t.run(async (ctx) => {
      const m = await seedMeasurementStorage(ctx, USER_A.tokenIdentifier)
      const responseRow = (await ctx.db.get(m.rows.learnResponses))!
      const { _id, _creationTime, ...rest } = responseRow
      if (!('contextPins' in rest) || rest.contextPins.kind !== 'session') {
        throw new Error('Expected session-scoped learnResponses fixture row')
      }
      const linkedResponseId = await ctx.db.insert('learnResponses', {
        ...rest,
        learningVoidId: fixture.learningVoidId,
        blueprintRevisionId: fixture.blueprintRevisionId,
        objectiveId: fixture.objectiveId,
        contextPins: {
          ...rest.contextPins,
          studyPlanId: fixture.studyPlanId,
          studyPlanRevisionId: fixture.studyPlanRevisionId,
          studySessionId: fixture.studySessionId,
          sessionContentId: fixture.sessionContentId,
        },
      })
      await ctx.db.insert('learnResponseEvidenceLinks', {
        storageVersion: 'learn-v2.measurement-storage.v1',
        userId: USER_A.tokenIdentifier,
        submissionId: linkedResponseId,
        learningVoidId: fixture.learningVoidId,
        aggregate: { learningVoidId: fixture.learningVoidId },
        dependency: {
          kind: 'snapshot',
          sourceSnapshotId: fixture.webSnapshotId!,
          sourceSnapshotRevision: 1,
          sourceRecordRevision: 1,
          supportManifestDigest: 'sha256:submission-link',
        },
        evidenceStatus: 'available',
        createdAt: BASE_TIME,
      })
      return linkedResponseId
    })

    // Record a valid turn carrying ONLY clean folder pins PLUS the submissionId.
    const recorded = await asA.mutation(api.learnM2Tutor.recordTutorInteraction, {
      studySessionId: fixture.studySessionId,
      action: 'explain_simpler',
      provenanceTier: 'T0',
      tutorResponse: 'SUBMISSION_LINKED_TURN_SECRET_TEXT: equilibrium clears excess demand.',
      pinnedSourceSnapshotIds: [fixture.folderSnapshotId],
      citedSourceSnapshotIds: [fixture.folderSnapshotId],
      submissionId,
    })
    expect(recorded.enabled).toBe(true)

    // Before withdrawal: historical turn is unredacted.
    const beforeCtx = await asA.query(api.learnM2Tutor.getSessionTutorContext, {
      studySessionId: fixture.studySessionId,
    })
    expect(beforeCtx.enabled).toBe(true)
    if (!beforeCtx.enabled) return
    expect(beforeCtx.recentTurns[0]?.sourceWithdrawnRedacted).toBe(false)
    expect(beforeCtx.recentTurns[0]?.tutorResponse).toContain('SUBMISSION_LINKED_TURN_SECRET_TEXT')

    // Canonically withdraw the submission-linked web source.
    await t.run(async (ctx) => {
      await withdrawObservedPublicAccess(ctx, {
        urls: [fixture.webUrl],
        reason: 'noarchive',
        now: BASE_TIME + 5_000,
      })
    })

    // 1. Live turn history redacts even though pinned/cited snapshots are still clean folder docs.
    const afterCtx = await asA.query(api.learnM2Tutor.getSessionTutorContext, {
      studySessionId: fixture.studySessionId,
    })
    expect(afterCtx.enabled).toBe(true)
    if (!afterCtx.enabled) return
    expect(afterCtx.submissionEvidenceWithdrawn).toBe(true)
    expect(afterCtx.recentTurns[0]?.sourceWithdrawnRedacted).toBe(true)
    expect(afterCtx.recentTurns[0]?.tutorResponse).toBe('[Redacted: source withdrawn]')
    expect(afterCtx.recentTurns[0]?.citedSourceSnapshotIds).toEqual([])

    // 2. Rollback dataExport.ts (both M2 and Learn V2 OFF!) ALSO redacts the stored turn fail-closed.
    m2Flags.enabled = false
    vi.stubEnv('LEARN_V2_ENABLED', 'false')
    const authId = await authorizeExport(asA)
    const exportedPage = await asA.query(api.dataExport.getUserDataPage, {
      collection: 'learnSessionTutorTurns',
      authorizationId: authId,
      paginationOpts: { cursor: null, numItems: 8 },
    })
    expect(exportedPage.page).toHaveLength(1)
    const exportedRow = exportedPage.page[0] as Record<string, unknown>
    expect(exportedRow.sourceWithdrawnRedacted).toBe(true)
    expect(exportedRow.tutorResponse).toBeUndefined()
    expect(exportedRow.citedSourceSnapshotIds).toBeUndefined()
    expect(JSON.stringify(exportedPage.page)).not.toContain('SUBMISSION_LINKED_TURN_SECRET_TEXT')
  }, 45_000)

  test('F4: session response scan uses +1 overflow sentinel and fails closed when 17 responses exist and response 17 links a withdrawn source', async () => {
    const t = convexTest(schema, modules)
    const fixture = await seedTutorSessionFixture(t, USER_A, {
      withPublicWebSource: true,
      webUrl: 'https://oer.example.org/econ/response-17-overflow',
    })
    const asA = t.withIdentity(USER_A)

    // Seed 17 responses for this session where ONLY response #17 links the withdrawn web source.
    await t.run(async (ctx) => {
      const m = await seedMeasurementStorage(ctx, USER_A.tokenIdentifier)
      const responseRow = (await ctx.db.get(m.rows.learnResponses))!
      const { _id, _creationTime, ...rest } = responseRow
      if (!('contextPins' in rest) || rest.contextPins.kind !== 'session') {
        throw new Error('Expected session-scoped learnResponses fixture row')
      }
      let seventeenthId: Id<'learnResponses'> | undefined
      for (let i = 1; i <= 17; i++) {
        const insertedId = await ctx.db.insert('learnResponses', {
          ...rest,
          learningVoidId: fixture.learningVoidId,
          blueprintRevisionId: fixture.blueprintRevisionId,
          objectiveId: fixture.objectiveId,
          contextPins: {
            ...rest.contextPins,
            studyPlanId: fixture.studyPlanId,
            studyPlanRevisionId: fixture.studyPlanRevisionId,
            studySessionId: fixture.studySessionId,
            sessionContentId: fixture.sessionContentId,
          },
        })
        if (i === 17) seventeenthId = insertedId
      }
      await ctx.db.insert('learnResponseEvidenceLinks', {
        storageVersion: 'learn-v2.measurement-storage.v1',
        userId: USER_A.tokenIdentifier,
        submissionId: seventeenthId!,
        learningVoidId: fixture.learningVoidId,
        aggregate: { learningVoidId: fixture.learningVoidId },
        dependency: {
          kind: 'snapshot',
          sourceSnapshotId: fixture.webSnapshotId!,
          sourceSnapshotRevision: 1,
          sourceRecordRevision: 1,
          supportManifestDigest: 'sha256:resp17',
        },
        evidenceStatus: 'available',
        createdAt: BASE_TIME,
      })
      await withdrawObservedPublicAccess(ctx, {
        urls: [fixture.webUrl],
        reason: 'robots_denied',
        now: BASE_TIME + 5_000,
      })
    })

    // Implicit session query (NO explicit submissionId) MUST detect overflow and report submissionEvidenceWithdrawn === true.
    const ctxResult = await asA.query(api.learnM2Tutor.getSessionTutorContext, {
      studySessionId: fixture.studySessionId,
    })
    expect(ctxResult.enabled).toBe(true)
    if (!ctxResult.enabled) return
    expect(ctxResult.submissionEvidenceWithdrawn).toBe(true)

    // Ordinary registered write (NO explicit submissionId) MUST fail closed with zero rows written.
    await expect(asA.mutation(api.learnM2Tutor.recordTutorInteraction, {
      studySessionId: fixture.studySessionId,
      action: 'explain_simpler',
      provenanceTier: 'T0',
      tutorResponse: 'Should be blocked by response-17 overflow sentinel',
      pinnedSourceSnapshotIds: [fixture.folderSnapshotId],
    })).rejects.toThrow(/Submission-linked source evidence has been withdrawn/i)

    const persistedTurns = await t.run(ctx =>
      ctx.db.query('learnSessionTutorTurns').withIndex('by_userId', q => q.eq('userId', USER_A.tokenIdentifier)).collect(),
    )
    expect(persistedTurns).toHaveLength(0)
  })

  test('bounded-scan index filtering prevents historical sessions or other steps from crowding out exact hint state and reports truthful truncated flag (G-08)', async () => {
    const t = convexTest(schema, modules)
    const oldSession = await seedTutorSessionFixture(t, USER_A, { title: 'Historical Session' })
    const activeSession = await seedTutorSessionFixture(t, USER_A, { title: 'Active Session' })
    const asA = t.withIdentity(USER_A)

    // Insert 25 turns in oldSession and 12 turns on another stepKey of activeSession, plus 6 turns on 'step_target'.
    await asA.mutation(api.learnM2Tutor.recordTutorInteraction, {
      studySessionId: activeSession.studySessionId,
      stepKey: 'step_target',
      action: 'progressive_hint',
      requestedHintTier: 1,
      provenanceTier: 'T0',
      tutorResponse: 'Target H1',
      pinnedSourceSnapshotIds: [activeSession.folderSnapshotId],
    })
    await asA.mutation(api.learnM2Tutor.recordTutorInteraction, {
      studySessionId: activeSession.studySessionId,
      stepKey: 'step_target',
      action: 'progressive_hint',
      requestedHintTier: 2,
      provenanceTier: 'T0',
      tutorResponse: 'Target H2',
      pinnedSourceSnapshotIds: [activeSession.folderSnapshotId],
    })
    for (let i = 0; i < 4; i++) {
      await asA.mutation(api.learnM2Tutor.recordTutorInteraction, {
        studySessionId: activeSession.studySessionId,
        stepKey: 'step_target',
        action: 'explain_simpler',
        provenanceTier: 'T0',
        tutorResponse: `Target explanation ${i}`,
        pinnedSourceSnapshotIds: [activeSession.folderSnapshotId],
      })
    }
    for (let i = 0; i < 25; i++) {
      await asA.mutation(api.learnM2Tutor.recordTutorInteraction, {
        studySessionId: oldSession.studySessionId,
        stepKey: 'step_target',
        action: 'explain_simpler',
        provenanceTier: 'T0',
        tutorResponse: `Old session turn ${i}`,
        pinnedSourceSnapshotIds: [oldSession.folderSnapshotId],
      })
    }
    for (let i = 0; i < 12; i++) {
      await asA.mutation(api.learnM2Tutor.recordTutorInteraction, {
        studySessionId: activeSession.studySessionId,
        stepKey: 'step_other',
        action: 'explain_simpler',
        provenanceTier: 'T0',
        tutorResponse: `Other step turn ${i}`,
        pinnedSourceSnapshotIds: [activeSession.folderSnapshotId],
      })
    }

    // Request bounded recentTurnsLimit = 3 on activeSession/step_target:
    // Exact state is still H2 / contaminated, truncated === true, and zero bleed from oldSession or step_other!
    const ctx = await asA.query(api.learnM2Tutor.getSessionTutorContext, {
      studySessionId: activeSession.studySessionId,
      stepKey: 'step_target',
      recentTurnsLimit: 3,
    })
    expect(ctx.enabled).toBe(true)
    if (!ctx.enabled) return
    expect(ctx.state.currentHintTier).toBe(2)
    expect(ctx.assistedAttemptContaminated).toBe(true)
    expect(ctx.recentTurns).toHaveLength(3)
    expect(ctx.truncated).toBe(true)
    expect(ctx.recentTurns.every(turn => turn.studySessionId === String(activeSession.studySessionId) && turn.stepKey === 'step_target')).toBe(true)
  })
})

describe('convex/learnM2Tutor — pre-bootstrap owner stamp, rollback ZIP export & account deletion drain (G-05)', () => {
  test('fails closed if owner users row is absent, atomically stamps hasM2DailyLoopRecords, exports cleanly after rollback, and drains all tutor turns to 0 on account deletion', async () => {
    const t = convexTest(schema, modules)
    const fixture = await seedTutorSessionFixture(t, USER_A)
    const asA = t.withIdentity(USER_A)

    // Verify owner marker starts unset, then gets atomically stamped on write.
    const beforeFlag = await t.run(async (ctx) => {
      const user = await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', USER_A.tokenIdentifier)).unique()
      return user?.hasM2DailyLoopRecords
    })
    expect(beforeFlag).toBeNull()

    await asA.mutation(api.learnM2Tutor.recordTutorInteraction, {
      studySessionId: fixture.studySessionId,
      action: 'progressive_hint',
      requestedHintTier: 1,
      provenanceTier: 'T0',
      tutorResponse: 'Stamped turn H1',
      pinnedSourceSnapshotIds: [fixture.folderSnapshotId],
    })
    await asA.mutation(api.learnM2Tutor.requestFreshIndependentProblem, {
      studySessionId: fixture.studySessionId,
      pinnedSourceSnapshotIds: [fixture.folderSnapshotId],
    })

    const afterFlag = await t.run(async (ctx) => {
      const user = await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', USER_A.tokenIdentifier)).unique()
      return user?.hasM2DailyLoopRecords
    })
    expect(afterFlag).toBe(true)

    // Rollback flags OFF and Learn V2 OFF — rollback ZIP export MUST still surface learnSessionTutorTurns without Learn V2 entitlement gating!
    m2Flags.enabled = false
    vi.stubEnv('LEARN_V2_ENABLED', 'false')

    const exportMeta = await asA.query(api.dataExport.getExportMetadata, {})
    expect(exportMeta.m2DailyLoopCollections).toContain('learnSessionTutorTurns')

    const authId = await authorizeExport(asA)
    const exportedPage = await asA.query(api.dataExport.getUserDataPage, {
      collection: 'learnSessionTutorTurns',
      authorizationId: authId,
      paginationOpts: { cursor: null, numItems: 8 },
    })
    expect(exportedPage.page).toHaveLength(2)
    expect(JSON.stringify(exportedPage.page)).not.toContain(fixture.canary)

    // Full account deletion drains every learnSessionTutorTurns row for USER_A to 0 while leaving USER_B untouched.
    m2Flags.enabled = true
    vi.stubEnv('LEARN_V2_ENABLED', 'true')
    const fixtureB = await seedTutorSessionFixture(t, USER_B, { title: 'Bob Subject' })
    const asB = t.withIdentity(USER_B)
    await asB.mutation(api.learnM2Tutor.recordTutorInteraction, {
      studySessionId: fixtureB.studySessionId,
      action: 'explain_simpler',
      provenanceTier: 'T0',
      tutorResponse: 'Bob turn',
      pinnedSourceSnapshotIds: [fixtureB.folderSnapshotId],
    })

    m2Flags.enabled = false
    await t.mutation(internal.accountDeletion.deleteAccountCascade, { userId: USER_A.tokenIdentifier })
    await drainAccountDeletion(t, USER_A.tokenIdentifier)

    const remaining = await t.run(async (ctx) => ({
      aTurns: await ctx.db.query('learnSessionTutorTurns').withIndex('by_userId', q => q.eq('userId', USER_A.tokenIdentifier)).collect(),
      bTurns: await ctx.db.query('learnSessionTutorTurns').withIndex('by_userId', q => q.eq('userId', USER_B.tokenIdentifier)).collect(),
    }))
    expect(remaining.aTurns).toHaveLength(0)
    expect(remaining.bTurns).toHaveLength(1)

    // Pre-bootstrap missing users row fails closed (via requireLearnV2MutationAccess / markOwnerHasM2DailyLoopRecords) with zero tutor rows created.
    m2Flags.enabled = true
    vi.stubEnv('LEARN_V2_ENABLED', 'true')
    const MISSING = { tokenIdentifier: 'https://auth.example.com|m2_missing_owner', name: 'Missing Owner' }
    const missingFixture = await seedTutorSessionFixture(t, MISSING, { createOwnerUser: false })
    await expect(t.withIdentity(MISSING).mutation(api.learnM2Tutor.recordTutorInteraction, {
      studySessionId: missingFixture.studySessionId,
      action: 'explain_simpler',
      provenanceTier: 'T0',
      tutorResponse: 'Should fail without users row',
      pinnedSourceSnapshotIds: [missingFixture.folderSnapshotId],
    })).rejects.toThrow()
    const missingRows = await t.run(ctx =>
      ctx.db.query('learnSessionTutorTurns').withIndex('by_userId', q => q.eq('userId', MISSING.tokenIdentifier)).collect(),
    )
    expect(missingRows).toHaveLength(0)
  }, 25_000)

  test('Stage B #1: short held-out prompt (Solve 7x=119) and legacy independent_application block are blocked across all five output paths and absent from history/export', async () => {
    const t = convexTest(schema, modules)
    const fixture = await seedTutorSessionFixture(t, USER_A)
    const asA = t.withIdentity(USER_A)

    await t.run(async (ctx) => {
      await ctx.db.insert('sessionContentBlocks', {
        userId: USER_A.tokenIdentifier,
        sessionContentId: fixture.sessionContentId,
        order: 10,
        kind: 'assessment_prompt',
        content: 'Solve 7x=119',
      })
      await ctx.db.insert('sessionContentBlocks', {
        userId: USER_A.tokenIdentifier,
        sessionContentId: fixture.sessionContentId,
        order: 11,
        kind: 'independent_application',
        content: 'Compute the instantaneous marginal rate of substitution along the indifference curve.',
      })
    })

    const payloads = [
      // Short held-out prompt across all 5 paths
      {
        action: 'explain_simpler' as const,
        tutorResponse: 'Start by trying: Solve 7x=119 step by step.',
      },
      {
        action: 'show_diagram' as const,
        tutorResponse: 'Clean diagram caption.',
        mermaidSource: 'flowchart TD\nA["Solve 7x=119"] --> B["Result"]',
        mermaidDescription: 'Clean diagram description.',
      },
      {
        action: 'show_diagram' as const,
        tutorResponse: 'Clean diagram caption.',
        mermaidSource: 'flowchart TD\nA["Start"] --> B["End"]',
        mermaidDescription: 'Walkthrough for Solve 7x=119 in one step.',
      },
      {
        action: 'revise_before_answer' as const,
        learnerPrompt: 'My initial draft attempt.',
        tutorResponse: 'Clean review response.',
        revisionCheckpoints: ['Verify Solve 7x=119 before submitting.'],
      },
      {
        action: 'revise_before_answer' as const,
        learnerPrompt: 'My initial draft attempt.',
        tutorResponse: 'Clean review response.',
        revisionCheckpoints: ['Solve 7x', '119'],
      },
      // Legacy independent_application block across all 5 paths
      {
        action: 'explain_simpler' as const,
        tutorResponse: 'You need to compute the instantaneous marginal rate of substitution along the indifference curve.',
      },
      {
        action: 'show_diagram' as const,
        tutorResponse: 'Clean diagram caption.',
        mermaidSource: 'flowchart TD\nA["Compute the instantaneous marginal rate of substitution along the indifference curve"] --> B["Done"]',
        mermaidDescription: 'Clean description.',
      },
      {
        action: 'show_diagram' as const,
        tutorResponse: 'Clean diagram caption.',
        mermaidSource: 'flowchart TD\nA["Start"] --> B["Done"]',
        mermaidDescription: 'Compute the instantaneous marginal rate of substitution along the indifference curve.',
      },
      {
        action: 'revise_before_answer' as const,
        learnerPrompt: 'My initial draft attempt.',
        tutorResponse: 'Clean review response.',
        revisionCheckpoints: ['Compute the instantaneous marginal rate of substitution along the indifference curve.'],
      },
      {
        action: 'revise_before_answer' as const,
        learnerPrompt: 'My initial draft attempt.',
        tutorResponse: 'Clean review response.',
        revisionCheckpoints: [
          'Compute the instantaneous marginal rate',
          'of substitution along the indifference curve',
        ],
      },
    ]

    for (const payload of payloads) {
      await expect(asA.mutation(api.learnM2Tutor.recordTutorInteraction, {
        studySessionId: fixture.studySessionId,
        provenanceTier: 'T0',
        pinnedSourceSnapshotIds: [fixture.folderSnapshotId],
        ...payload,
      })).rejects.toThrow(/Learn Standard #20/u)
    }

    const ctxAfter = await asA.query(api.learnM2Tutor.getSessionTutorContext, {
      studySessionId: fixture.studySessionId,
    })
    expect(ctxAfter.enabled).toBe(true)
    if (!ctxAfter.enabled) return
    expect(ctxAfter.recentTurns).toHaveLength(0)

    m2Flags.enabled = false
    vi.stubEnv('LEARN_V2_ENABLED', 'false')
    const authId = await authorizeExport(asA)
    const exportedPage = await asA.query(api.dataExport.getUserDataPage, {
      collection: 'learnSessionTutorTurns',
      authorizationId: authId,
      paginationOpts: { cursor: null, numItems: 8 },
    })
    expect(exportedPage.page).toHaveLength(0)
  }, 30_000)

  test('Stage B #2: follow-up turn omitting optional submissionId inherits submission withdrawal dependencies for history, rollback export, and future persistence', async () => {
    const t = convexTest(schema, modules)
    const fixture = await seedTutorSessionFixture(t, USER_A, {
      withPublicWebSource: true,
    })
    const asA = t.withIdentity(USER_A)

    const submissionId = await t.run(async (ctx) => {
      const m = await seedMeasurementStorage(ctx, USER_A.tokenIdentifier)
      const responseRow = (await ctx.db.get(m.rows.learnResponses))!
      const { _id, _creationTime, ...rest } = responseRow
      if (!('contextPins' in rest) || rest.contextPins.kind !== 'session') {
        throw new Error('Expected session-scoped learnResponses fixture row')
      }
      const respId = await ctx.db.insert('learnResponses', {
        ...rest,
        learningVoidId: fixture.learningVoidId,
        blueprintRevisionId: fixture.blueprintRevisionId,
        objectiveId: fixture.objectiveId,
        contextPins: {
          ...rest.contextPins,
          studyPlanId: fixture.studyPlanId,
          studyPlanRevisionId: fixture.studyPlanRevisionId,
          studySessionId: fixture.studySessionId,
          sessionContentId: fixture.sessionContentId,
        },
      })
      await ctx.db.insert('learnResponseEvidenceLinks', {
        userId: USER_A.tokenIdentifier,
        storageVersion: 'learn-v2.measurement-storage.v1',
        submissionId: respId,
        learningVoidId: fixture.learningVoidId,
        aggregate: { learningVoidId: fixture.learningVoidId },
        dependency: {
          kind: 'snapshot',
          sourceSnapshotId: fixture.webSnapshotId!,
          sourceSnapshotRevision: 1,
          sourceRecordRevision: 1,
          supportManifestDigest: 'sha256:stageb2-link',
        },
        evidenceStatus: 'available',
        createdAt: BASE_TIME,
      })
      return respId
    })

    // Turn 1: linked directly to submissionId (only clean folder pinned).
    await asA.mutation(api.learnM2Tutor.recordTutorInteraction, {
      studySessionId: fixture.studySessionId,
      action: 'explain_simpler',
      provenanceTier: 'T0',
      tutorResponse: 'TURN1_DERIVED_SECRET: initial explanation.',
      pinnedSourceSnapshotIds: [fixture.folderSnapshotId],
      citedSourceSnapshotIds: [fixture.folderSnapshotId],
      submissionId,
    })

    // Turn 2: follow-up turn OMITTING optional submissionId, reproducing derived historical text.
    await asA.mutation(api.learnM2Tutor.recordTutorInteraction, {
      studySessionId: fixture.studySessionId,
      action: 'explain_simpler',
      provenanceTier: 'T0',
      tutorResponse: 'TURN2_FOLLOWUP_DERIVED_SECRET: follows up on Turn 1.',
      pinnedSourceSnapshotIds: [fixture.folderSnapshotId],
      citedSourceSnapshotIds: [fixture.folderSnapshotId],
    })

    // Canonically withdraw submissionId's web source.
    await t.run(async (ctx) => {
      await withdrawObservedPublicAccess(ctx, {
        urls: [fixture.webUrl],
        reason: 'noarchive',
        now: BASE_TIME + 5_000,
      })
    })

    // 1. Live history redacts BOTH Turn 1 and Turn 2!
    const afterCtx = await asA.query(api.learnM2Tutor.getSessionTutorContext, {
      studySessionId: fixture.studySessionId,
    })
    expect(afterCtx.enabled).toBe(true)
    if (!afterCtx.enabled) return
    expect(afterCtx.submissionEvidenceWithdrawn).toBe(true)
    expect(afterCtx.recentTurns).toHaveLength(2)
    for (const turn of afterCtx.recentTurns) {
      expect(turn.sourceWithdrawnRedacted).toBe(true)
      expect(turn.tutorResponse).toBe('[Redacted: source withdrawn]')
    }
    expect(JSON.stringify(afterCtx.recentTurns)).not.toContain('TURN1_DERIVED_SECRET')
    expect(JSON.stringify(afterCtx.recentTurns)).not.toContain('TURN2_FOLLOWUP_DERIVED_SECRET')

    // 2. Rollback dataExport (both M2 and Learn V2 OFF) redacts BOTH Turn 1 and Turn 2!
    m2Flags.enabled = false
    vi.stubEnv('LEARN_V2_ENABLED', 'false')
    const authId = await authorizeExport(asA)
    const exportedPage = await asA.query(api.dataExport.getUserDataPage, {
      collection: 'learnSessionTutorTurns',
      authorizationId: authId,
      paginationOpts: { cursor: null, numItems: 8 },
    })
    expect(exportedPage.page).toHaveLength(2)
    for (const row of exportedPage.page as Array<Record<string, unknown>>) {
      expect(row.sourceWithdrawnRedacted).toBe(true)
      expect(row.tutorResponse).toBeUndefined()
    }
    expect(JSON.stringify(exportedPage.page)).not.toContain('TURN1_DERIVED_SECRET')
    expect(JSON.stringify(exportedPage.page)).not.toContain('TURN2_FOLLOWUP_DERIVED_SECRET')
  }, 45_000)

  test('Stage B P1: blocks non-space-delimited CJK (independent_application) and symbol-only (assessment_prompt) held-out prompts across all output surfaces, live history, and rollback export', async () => {
    const t = convexTest(schema, modules)
    const fixture = await seedTutorSessionFixture(t, USER_A)
    const asA = t.withIdentity(USER_A)

    await t.run(async (ctx) => {
      await ctx.db.insert('sessionContentBlocks', {
        userId: USER_A.tokenIdentifier,
        sessionContentId: fixture.sessionContentId,
        order: 9,
        kind: 'independent_application',
        content: '计算37×19',
      })
      await ctx.db.insert('sessionContentBlocks', {
        userId: USER_A.tokenIdentifier,
        sessionContentId: fixture.sessionContentId,
        order: 10,
        kind: 'assessment_prompt',
        content: '▲ ● ▲ ● ?',
      })
    })

    const leakAttempts = [
      { action: 'explain_simpler' as const, tutorResponse: '我们来计算37×19。' },
      { action: 'show_diagram' as const, tutorResponse: 'Clean reply.', mermaidSource: 'flowchart TD\n  A[我们来计算37×19] --> B[步骤]', mermaidDescription: 'Clean diagram.' },
      { action: 'show_diagram' as const, tutorResponse: 'Clean reply.', mermaidSource: 'flowchart TD\n  A[步骤一] --> B[步骤二]', mermaidDescription: '我们来计算37×19。' },
      { action: 'revise_before_answer' as const, tutorResponse: 'Clean reply.', learnerPrompt: 'My draft step 1.', revisionCheckpoints: ['我们来计算37×19。'] },
      { action: 'explain_simpler' as const, tutorResponse: 'Next shape: ▲ ● ▲ ● ?' },
      { action: 'show_diagram' as const, tutorResponse: 'Clean reply.', mermaidSource: 'flowchart TD\n  A["Next shape: ▲ ● ▲ ● ?"] --> B[Done]', mermaidDescription: 'Clean diagram.' },
      { action: 'show_diagram' as const, tutorResponse: 'Clean reply.', mermaidSource: 'flowchart TD\n  A[Start] --> B[End]', mermaidDescription: 'Next shape: ▲ ● ▲ ● ?' },
      { action: 'revise_before_answer' as const, tutorResponse: 'Clean reply.', learnerPrompt: 'My draft step 1.', revisionCheckpoints: ['Next shape: ▲ ● ▲ ● ?'] },
    ]

    for (const attempt of leakAttempts) {
      await expect(asA.mutation(api.learnM2Tutor.recordTutorInteraction, {
        studySessionId: fixture.studySessionId,
        action: attempt.action,
        provenanceTier: 'T0',
        tutorResponse: attempt.tutorResponse,
        pinnedSourceSnapshotIds: [fixture.folderSnapshotId],
        citedSourceSnapshotIds: [fixture.folderSnapshotId],
        ...(attempt.learnerPrompt ? { learnerPrompt: attempt.learnerPrompt } : {}),
        ...(attempt.mermaidSource ? { mermaidSource: attempt.mermaidSource, mermaidDescription: attempt.mermaidDescription } : {}),
        ...(attempt.revisionCheckpoints ? { revisionCheckpoints: attempt.revisionCheckpoints } : {}),
      })).rejects.toThrow(/Learn Standard #20/i)
    }

    // Benign control still persists cleanly.
    await asA.mutation(api.learnM2Tutor.recordTutorInteraction, {
      studySessionId: fixture.studySessionId,
      action: 'explain_simpler',
      provenanceTier: 'T0',
      tutorResponse: 'Review how outer and inner derivatives combine step by step.',
      pinnedSourceSnapshotIds: [fixture.folderSnapshotId],
      citedSourceSnapshotIds: [fixture.folderSnapshotId],
    })

    const ctxAfter = await asA.query(api.learnM2Tutor.getSessionTutorContext, {
      studySessionId: fixture.studySessionId,
    })
    expect(ctxAfter.enabled).toBe(true)
    if (!ctxAfter.enabled) return
    expect(ctxAfter.recentTurns).toHaveLength(1)
    expect(JSON.stringify(ctxAfter.recentTurns)).not.toContain('计算37×19')
    expect(JSON.stringify(ctxAfter.recentTurns)).not.toContain('▲ ● ▲ ● ?')

    // Rollback export (M2 + Learn V2 OFF) contains zero leaked prompts.
    m2Flags.enabled = false
    vi.stubEnv('LEARN_V2_ENABLED', 'false')
    const authId = await authorizeExport(asA)
    const exportedPage = await asA.query(api.dataExport.getUserDataPage, {
      collection: 'learnSessionTutorTurns',
      authorizationId: authId,
      paginationOpts: { cursor: null, numItems: 8 },
    })
    expect(exportedPage.page).toHaveLength(1)
    expect(JSON.stringify(exportedPage.page)).not.toContain('计算37×19')
    expect(JSON.stringify(exportedPage.page)).not.toContain('▲ ● ▲ ● ?')
  }, 45_000)
})
