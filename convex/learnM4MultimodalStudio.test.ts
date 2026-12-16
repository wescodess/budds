/// <reference types="vite/client" />
import { convexTest, type TestConvex } from 'convex-test'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { api, internal } from './_generated/api'
import type { Id } from './_generated/dataModel'
import schema from './schema'
import { readAuthority, readRepresentationAuthority, withdrawObservedPublicAccess } from './lib/learnPhaseGSourceAuthority'
import { drainLearnM4MultimodalForAccountDeletion } from './learnM4MultimodalStudio'
import {
  LEARN_M4_MULTIMODAL_OWNER_COLLECTIONS,
  LEARN_M4_MULTIMODAL_POLICY_VERSION,
} from '../shared/learn-m4-multimodal-capabilities'
import {
  LEARN_M4_MULTIMODAL_CONTRACT_VERSION,
  buildConceptMicroLabCacheKey,
} from '../shared/learn-m4-multimodal-voids'
import {
  LEARN_M4_MICROLAB_CONTRACT_VERSION,
  MICROLAB_T0_PROVENANCE_LABEL,
  getDeclarativeMicroLabTemplateById,
} from '../shared/learn-m4-microlabs'
import {
  LEARN_V2_ASSESSMENT_V2_VERSION,
  LEARN_V2_MASTERY_LADDER_THRESHOLD_VERSION,
  LEARN_V2_MASTERY_LADDER_TRANSITION_VERSION,
} from '../shared/learn-v2-mastery-ladder'
import { authorizeExport } from '../tests/fixtures/learn-v2-personal-export'
import { seedMeasurementStorage } from '../tests/fixtures/learn-v2-measurement-storage'

const m4Flags = vi.hoisted(() => ({
  enabled: false,
  actualHasM4: true,
  actualStudioBackend: true,
}))

const phaseGFlags = vi.hoisted(() => ({
  enabled: false,
}))

vi.mock('../shared/learn-phase-g-capabilities', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../shared/learn-phase-g-capabilities')>()
  return {
    ...actual,
    get HAS_PHASE_G_CAPABILITIES() { return phaseGFlags.enabled },
    get LEARN_PHASE_G_CAPABILITIES() {
      return Object.freeze({
        ...actual.LEARN_PHASE_G_CAPABILITIES,
        sharedPublicSourceCache: phaseGFlags.enabled,
      })
    },
  }
})

vi.mock('../shared/learn-m4-multimodal-capabilities', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../shared/learn-m4-multimodal-capabilities')>()
  m4Flags.actualHasM4 = actual.HAS_M4_MULTIMODAL_CAPABILITIES
  m4Flags.actualStudioBackend = actual.LEARN_M4_MULTIMODAL_CAPABILITIES.studioBackend
  return {
    ...actual,
    get HAS_M4_MULTIMODAL_CAPABILITIES() { return m4Flags.enabled },
    get LEARN_M4_MULTIMODAL_CAPABILITIES() {
      return Object.freeze({
        studioBackend: m4Flags.enabled,
        audioMilestoneLectures: m4Flags.enabled,
        oralTeachBack: m4Flags.enabled,
        maintenanceDrills: m4Flags.enabled,
        activeViewingVideo: m4Flags.enabled,
        conceptLabCache: m4Flags.enabled,
      })
    },
    isLearnM4MultimodalStudioBackendEnabled: () => m4Flags.enabled,
    isLearnM4AudioMilestoneLecturesEnabled: () => m4Flags.enabled,
    isLearnM4OralTeachBackEnabled: () => m4Flags.enabled,
    isLearnM4MaintenanceDrillsEnabled: () => m4Flags.enabled,
    isLearnM4ActiveViewingVideoEnabled: () => m4Flags.enabled,
    isLearnM4ConceptLabCacheEnabled: () => m4Flags.enabled,
  }
})

const modules = import.meta.glob(['./**/*.ts', '!./**/*.test.ts'])
const BASE_TIME = Date.UTC(2026, 11, 15, 14, 0, 0)
const SOURCE_A = 'https://openstax.org/details/books/introductory-statistics-2e'
const SOURCE_B = 'https://ocw.mit.edu/courses/18-05-introduction-to-probability-and-statistics-spring-2022'

const USER_A = { tokenIdentifier: 'https://m4-studio.example|owner_a', name: 'Owner A', email: 'a@example.com' }
const USER_B = { tokenIdentifier: 'https://m4-studio.example|owner_b', name: 'Owner B', email: 'b@example.com' }
const USER_UNENTITLED = { tokenIdentifier: 'https://m4-studio.example|no_v2', name: 'No V2', email: 'nov2@example.com' }

async function seedStudioOwner(
  t: TestConvex<typeof schema>,
  identity: { tokenIdentifier: string, name: string, email: string },
  options: {
    readonly learnV2Enabled?: boolean
    readonly planTier?: 'free' | 'harness_pro' | 'studio'
    readonly subscriptionStatus?: 'active' | 'canceled_immediately'
    readonly voidStatus?: 'active' | 'archived'
  } = {},
) {
  return await t.run(async (ctx) => {
    const userId = identity.tokenIdentifier
    const userDocId = await ctx.db.insert('users', {
      tokenIdentifier: userId,
      name: identity.name,
      email: identity.email,
      ...(options.learnV2Enabled !== false
        ? { learnV2Entitlement: { enabled: true, updatedAt: BASE_TIME } }
        : {}),
    })

    if (options.planTier === 'harness_pro' || options.planTier === 'studio') {
      await ctx.db.insert('learnM3BillingSubscriptions', {
        userId: userDocId,
        provider: 'stripe',
        providerCustomerId: `cus_${identity.name.toLowerCase().replace(/\s+/g, '_')}`,
        providerSubscriptionId: `sub_${identity.name.toLowerCase().replace(/\s+/g, '_')}`,
        planTier: options.planTier,
        billingInterval: 'monthly',
        status: options.subscriptionStatus ?? 'active',
        currentPeriodStartMs: BASE_TIME - 86_400_000,
        currentPeriodEndMs: BASE_TIME + 29 * 86_400_000,
        cancelAtPeriodEnd: false,
        lastEventCreatedMs: BASE_TIME,
        lastProviderEventId: `evt_${identity.name.toLowerCase().replace(/\s+/g, '_')}`,
        generation: 1,
        createdAt: BASE_TIME,
        updatedAt: BASE_TIME,
      })
    }

    const folderId = await ctx.db.insert('folders', {
      userId,
      name: `${identity.name} Folder`,
      documentCount: 0,
    })
    const learningVoidId = await ctx.db.insert('learningVoids', {
      userId,
      folderId,
      title: 'Probability & Bayes',
      status: options.voidStatus ?? 'active',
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
      sourcePolicy: 'folder_plus_web',
      createdAt: BASE_TIME,
      updatedAt: BASE_TIME,
    })
    await ctx.db.patch(learningVoidId, { activeBlueprintRevisionId: blueprintRevisionId })

    const objIndependent = await ctx.db.insert('learnObjectives', {
      userId,
      blueprintRevisionId,
      order: 0,
      title: 'Bayes Odds Updating',
      capability: 'Apply prior odds and likelihood ratios to update beliefs',
      depth: 'working',
    })
    const objRetained = await ctx.db.insert('learnObjectives', {
      userId,
      blueprintRevisionId,
      order: 1,
      title: 'Conditional Independence',
      capability: 'Distinguish marginal from conditional independence',
      depth: 'working',
    })
    const objPractising = await ctx.db.insert('learnObjectives', {
      userId,
      blueprintRevisionId,
      order: 2,
      title: 'Markov Chains',
      capability: 'Identify stationary distributions',
      depth: 'working',
    })
    const objNeedsReview = await ctx.db.insert('learnObjectives', {
      userId,
      blueprintRevisionId,
      order: 3,
      title: 'Law of Total Probability',
      capability: 'Partition event space cleanly',
      depth: 'working',
    })
    const objUnseen = await ctx.db.insert('learnObjectives', {
      userId,
      blueprintRevisionId,
      order: 4,
      title: 'Poisson Processes',
      capability: 'Model arrival rates',
      depth: 'working',
    })

    const insertLadder = async (
      objectiveId: Id<'learnObjectives'>,
      rung: 'practising' | 'independent' | 'retained' | 'needs_review',
    ) => {
      return await ctx.db.insert('learnMasteryLadderRecords', {
        userId,
        scopeKey: `${blueprintRevisionId}:${objectiveId}`,
        learningVoidId,
        blueprintRevisionId,
        objectiveId,
        assessmentVersion: LEARN_V2_ASSESSMENT_V2_VERSION,
        thresholdPolicyVersion: LEARN_V2_MASTERY_LADDER_THRESHOLD_VERSION,
        transitionPolicyVersion: LEARN_V2_MASTERY_LADDER_TRANSITION_VERSION,
        rung,
        liveReadiness: rung === 'independent' || rung === 'retained',
        evidenceAvailability: 'available',
        proofSequenceEpoch: 1,
        recordRevision: 1,
        lastDecisionSequence: 1,
        independentBasis: [],
        retainedBasis: [],
        createdAt: BASE_TIME,
        updatedAt: BASE_TIME,
      })
    }

    const ladderIndependentId = await insertLadder(objIndependent, 'independent')
    const ladderRetainedId = await insertLadder(objRetained, 'retained')
    await insertLadder(objPractising, 'practising')
    await insertLadder(objNeedsReview, 'needs_review')

    return {
      userDocId,
      folderId,
      learningVoidId,
      blueprintId,
      blueprintRevisionId,
      objIndependent,
      objRetained,
      objPractising,
      objNeedsReview,
      objUnseen,
      ladderIndependentId,
      ladderRetainedId,
    }
  })
}

function buildAudioLecturePayload(overrides: {
  readonly lectureId?: string
  readonly title?: string
  readonly sourceUrl?: string
  readonly durationMinutes?: number
  readonly extra?: Record<string, unknown>
} = {}) {
  const sourceUrl = overrides.sourceUrl ?? SOURCE_A
  const mins = overrides.durationMinutes ?? 8
  return {
    contractVersion: LEARN_M4_MULTIMODAL_CONTRACT_VERSION,
    mode: 'audio_milestone_lecture',
    lectureId: overrides.lectureId ?? 'lec-bayes-1',
    subjectId: 'subj-prob',
    milestoneId: 'ms-bayes-1',
    title: overrides.title ?? 'Rare Base Rates and Posterior Odds',
    summary: 'Grounded two-host walkthrough connecting prevalence, sensitivity, and specificity.',
    conceptIds: ['base-rate-dominance'],
    provenanceTier: 'T0',
    rightsDependent: true,
    sourceDependencies: [
      {
        canonicalUrl: sourceUrl,
        license: 'CC-BY-4.0',
        attribution: 'OpenStax Introductory Statistics 2e',
      },
    ],
    targetDurationMinutes: mins,
    hostFormat: 'two_host_grounded',
    awardsMastery: false,
    audioUrl: 'https://media.budds.example.org/audio/bayes-1.mp3',
    transcriptSegments: [
      {
        segmentIndex: 0,
        speaker: 'host_a',
        startSeconds: 0,
        endSeconds: 60,
        text: 'A sensitive test on a rare condition still yields many false positives.',
        citedSourceUrls: [sourceUrl],
      },
      {
        segmentIndex: 1,
        speaker: 'host_b',
        startSeconds: 60,
        endSeconds: 120,
        text: 'Updating odds via the likelihood ratio makes the trade-off immediate.',
        citedSourceUrls: [sourceUrl],
      },
    ],
    ...(overrides.extra ?? {}),
  }
}

function buildActiveViewingPayload(overrides: { readonly lessonId?: string, readonly sourceUrl?: string } = {}) {
  const sourceUrl = overrides.sourceUrl ?? SOURCE_B
  return {
    contractVersion: LEARN_M4_MULTIMODAL_CONTRACT_VERSION,
    mode: 'active_viewing_video',
    lessonId: overrides.lessonId ?? 'vid-bayes-1',
    title: 'Visual Odds Updating Walkthrough',
    conceptIds: ['base-rate-dominance'],
    videoUrl: 'https://media.budds.example.org/video/bayes-1.mp4',
    durationSeconds: 300,
    captionTrack: {
      language: 'en',
      cues: [{ startSeconds: 0, endSeconds: 60, text: 'Compare prior odds and likelihood ratio visually.' }],
    },
    accessibleTranscript: 'Compare prior odds and likelihood ratio visually across the area diagram.',
    preWatchPredictionPrompt: 'Predict whether false alarms outnumber true hits at 1% prevalence.',
    takeawaysPrompt: 'Summarize why specificity controls false-alarm volume.',
    uncertaintyPrompt: 'Name one edge case where test errors are correlated.',
    freshTransferPrompt: 'Apply the same odds diagram to email filtering.',
    textOnlyFallbackSummary: 'Text-only summary describing prior odds scaling by likelihood ratio.',
    provenanceTier: 'T0',
    rightsDependent: true,
    sourceDependencies: [
      {
        canonicalUrl: sourceUrl,
        license: 'CC-BY-4.0',
        attribution: 'MIT OpenCourseWare 18.05',
      },
    ],
    awardsMastery: false,
  }
}

function buildOralPromptPayload(overrides: { readonly promptId?: string, readonly conceptId?: string, readonly sourceUrl?: string } = {}) {
  const sourceUrl = overrides.sourceUrl ?? SOURCE_A
  return {
    contractVersion: LEARN_M4_MULTIMODAL_CONTRACT_VERSION,
    mode: 'oral_teach_back',
    protocolCode: 'SPEAK',
    promptId: overrides.promptId ?? 'speak-prompt-1',
    conceptId: overrides.conceptId ?? 'base-rate-dominance',
    title: 'Explain Base-Rate Dominance Aloud',
    prompt: 'Explain in your own words why rare prevalence creates high false-positive volume.',
    targetDurationSeconds: 60,
    supportsTranscriptFallback: true,
    awardsMastery: false,
    provenanceTier: 'T0',
    rightsDependent: true,
    sourceDependencies: [
      {
        canonicalUrl: sourceUrl,
        license: 'CC-BY-4.0',
        attribution: 'OpenStax Introductory Statistics 2e',
      },
    ],
  }
}

function buildOralFeedbackPayload(overrides: { readonly feedbackId?: string, readonly promptId?: string, readonly conceptId?: string, readonly sourceUrl?: string } = {}) {
  const sourceUrl = overrides.sourceUrl ?? SOURCE_A
  return {
    contractVersion: LEARN_M4_MULTIMODAL_CONTRACT_VERSION,
    mode: 'oral_teach_back',
    protocolCode: 'SPEAK',
    feedbackId: overrides.feedbackId ?? 'speak-fb-1',
    promptId: overrides.promptId ?? 'speak-prompt-1',
    conceptId: overrides.conceptId ?? 'base-rate-dominance',
    intelligibilityBand: 'clear',
    organizationBand: 'well_structured',
    conceptCoverageNotes: ['Accurately connected prior prevalence to false-positive count.'],
    followUpPrompt: 'What happens if a second independent test is applied?',
    transcriptExcerpt: 'When prevalence is one percent, ninety-nine percent of people are unaffected.',
    awardsMastery: false,
    provenanceTier: 'T0',
    rightsDependent: true,
    sourceDependencies: [
      {
        canonicalUrl: sourceUrl,
        license: 'CC-BY-4.0',
        attribution: 'OpenStax Introductory Statistics 2e',
      },
    ],
  }
}

function buildDrillCardPayload(overrides: {
  readonly cardId?: string
  readonly conceptId?: string
  readonly masteryRung?: string
  readonly sourceUrl?: string
  readonly dueAtMs?: number
} = {}) {
  const sourceUrl = overrides.sourceUrl ?? SOURCE_A
  return {
    contractVersion: LEARN_M4_MULTIMODAL_CONTRACT_VERSION,
    mode: 'maintenance_drill',
    cardId: overrides.cardId ?? 'card-bayes-1',
    conceptId: overrides.conceptId ?? 'base-rate-dominance',
    masteryRung: overrides.masteryRung ?? 'independent',
    evidenceAvailability: 'available',
    prompt: 'Write the Bayes rule relationship connecting prior odds and likelihood ratio.',
    estimatedSeconds: 45,
    dueAtMs: overrides.dueAtMs ?? BASE_TIME - 1_000,
    stabilityDays: 1,
    easeFactor: 2.5,
    repetitions: 1,
    intervalDays: 1,
    provenanceTier: 'T0',
    rightsDependent: true,
    sourceDependencies: [
      {
        canonicalUrl: sourceUrl,
        license: 'CC-BY-4.0',
        attribution: 'OpenStax Introductory Statistics 2e',
      },
    ],
    awardsMastery: false,
  }
}

function buildConceptLabCachePayload(overrides: {
  readonly conceptSlug?: string
  readonly sourceUrl?: string
  readonly digestChar?: string
} = {}) {
  const conceptSlug = overrides.conceptSlug ?? 'cs-graph-bfs-traversal'
  const sourceUrl = overrides.sourceUrl ?? SOURCE_A
  const sourceDigest = (overrides.digestChar ?? 'a').repeat(64)
  const baseTemplate = structuredClone(getDeclarativeMicroLabTemplateById('bfs-queue-traversal')!)
  const cacheKey = buildConceptMicroLabCacheKey({
    conceptSlug,
    engineKind: 'algorithm_stepper',
    schemaVersion: LEARN_M4_MICROLAB_CONTRACT_VERSION,
    sourceDigest,
  })
  return {
    contractVersion: LEARN_M4_MULTIMODAL_CONTRACT_VERSION,
    mode: 'concept_lab_cache',
    cacheKey,
    conceptSlug,
    engineKind: 'algorithm_stepper',
    schemaVersion: LEARN_M4_MICROLAB_CONTRACT_VERSION,
    sourceDigest,
    verifiedTrackSlug: 'introductory-statistics',
    cachedAtMs: BASE_TIME,
    awardsMastery: false,
    template: {
      ...baseTemplate,
      provenanceTier: 'T0',
      provenanceLabel: MICROLAB_T0_PROVENANCE_LABEL,
      rightsDependent: true,
      sourceDependencies: [
        {
          canonicalUrl: sourceUrl,
          license: 'CC-BY-4.0',
          attribution: 'OpenStax Introductory Statistics 2e',
        },
      ],
    },
  }
}

describe('convex/learnM4MultimodalStudio (M4-05B registered backend E2E)', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(BASE_TIME)
    vi.stubEnv('LEARN_V2_ENABLED', 'true')
    vi.stubEnv('NUXT_BETTER_AUTH_SECRET', 'synthetic-m4-export-secret')
    m4Flags.enabled = false
    phaseGFlags.enabled = false
  })

  afterEach(() => {
    m4Flags.enabled = false
    phaseGFlags.enabled = false
    vi.useRealTimers()
    vi.unstubAllEnvs()
  })

  test('ships strictly default-off with additive schema, zero DB writes, and exact disabled envelopes', async () => {
    expect(m4Flags.actualHasM4).toBe(false)
    expect(m4Flags.actualStudioBackend).toBe(false)
    expect(schema.tables.users.validator.fields.hasLearnM4MultimodalRecords).toBeDefined()
    for (const table of LEARN_M4_MULTIMODAL_OWNER_COLLECTIONS) {
      expect(schema.tables[table]).toBeDefined()
      expect(JSON.stringify(schema.tables[table].validator)).not.toContain('"kind":"any"')
    }

    const t = convexTest(schema, modules)
    const seeded = await seedStudioOwner(t, USER_A, { planTier: 'studio' })
    const asA = t.withIdentity(USER_A)

    const disabledMutation = {
      ok: false,
      enabled: false,
      policyVersion: LEARN_M4_MULTIMODAL_POLICY_VERSION,
      reason: 'multimodal_studio_disabled',
    }

    expect(await asA.query(api.learnM4MultimodalStudio.getMultimodalStudioState, {
      learningVoidId: seeded.learningVoidId,
    })).toBeNull()
    expect(await asA.mutation(api.learnM4MultimodalStudio.upsertMultimodalArtifact, {
      learningVoidId: seeded.learningVoidId,
      artifactKind: 'audio_milestone_lecture',
      payloadJson: JSON.stringify(buildAudioLecturePayload()),
    })).toEqual(disabledMutation)
    expect(await asA.mutation(api.learnM4MultimodalStudio.recordOralTeachBackFeedback, {
      learningVoidId: seeded.learningVoidId,
      payloadJson: JSON.stringify(buildOralFeedbackPayload()),
    })).toEqual(disabledMutation)
    expect(await asA.mutation(api.learnM4MultimodalStudio.recordMaintenanceDrillRating, {
      learningVoidId: seeded.learningVoidId,
      blueprintRevisionId: seeded.blueprintRevisionId,
      objectiveId: seeded.objIndependent,
      cardId: 'card-bayes-1',
      quality: 4,
    })).toEqual(disabledMutation)
    expect(await asA.mutation(api.learnM4MultimodalStudio.upsertConceptLabCacheEntry, {
      learningVoidId: seeded.learningVoidId,
      payloadJson: JSON.stringify(buildConceptLabCachePayload()),
    })).toEqual(disabledMutation)

    const counts = await t.run(async ctx => ({
      artifacts: (await ctx.db.query('learnM4MultimodalArtifacts').take(5)).length,
      drills: (await ctx.db.query('learnM4MaintenanceDrillStates').take(5)).length,
      cache: (await ctx.db.query('learnM4ConceptLabCache').take(5)).length,
      marker: (await ctx.db.get(seeded.userDocId))?.hasLearnM4MultimodalRecords,
    }))
    expect(counts).toEqual({ artifacts: 0, drills: 0, cache: 0, marker: undefined })
  })

  test('enforces auth, Learn V2 access, foreign-owner isolation, and archived-void fail-closed', async () => {
    m4Flags.enabled = true
    const t = convexTest(schema, modules)
    const seededA = await seedStudioOwner(t, USER_A, { planTier: 'studio' })
    await seedStudioOwner(t, USER_B, { planTier: 'studio' })
    await seedStudioOwner(t, USER_UNENTITLED, { learnV2Enabled: false })
    const archived = await seedStudioOwner(t, {
      tokenIdentifier: 'https://m4-studio.example|archived',
      name: 'Archived User',
      email: 'arch@example.com',
    }, { planTier: 'studio', voidStatus: 'archived' })

    const asB = t.withIdentity(USER_B)
    const asUnentitled = t.withIdentity(USER_UNENTITLED)
    const asArchived = t.withIdentity({ tokenIdentifier: 'https://m4-studio.example|archived' })

    // Anonymous and unentitled callers fail closed
    await expect(t.query(api.learnM4MultimodalStudio.getMultimodalStudioState, {
      learningVoidId: seededA.learningVoidId,
    })).rejects.toThrow(/Learn V2 access denied/i)
    await expect(asUnentitled.query(api.learnM4MultimodalStudio.getMultimodalStudioState, {
      learningVoidId: seededA.learningVoidId,
    })).rejects.toThrow(/Learn V2 access denied/i)
    await expect(asUnentitled.mutation(api.learnM4MultimodalStudio.upsertMultimodalArtifact, {
      learningVoidId: seededA.learningVoidId,
      artifactKind: 'active_viewing_video',
      payloadJson: JSON.stringify(buildActiveViewingPayload()),
    })).rejects.toThrow(/Learn V2 access denied/i)

    // Foreign owner query returns null (non-disclosing) and mutations fail closed
    expect(await asB.query(api.learnM4MultimodalStudio.getMultimodalStudioState, {
      learningVoidId: seededA.learningVoidId,
    })).toBeNull()
    await expect(asB.mutation(api.learnM4MultimodalStudio.upsertMultimodalArtifact, {
      learningVoidId: seededA.learningVoidId,
      artifactKind: 'active_viewing_video',
      payloadJson: JSON.stringify(buildActiveViewingPayload()),
    })).rejects.toThrow(/access denied/i)

    // Archived void returns null on read and fails closed on write
    expect(await asArchived.query(api.learnM4MultimodalStudio.getMultimodalStudioState, {
      learningVoidId: archived.learningVoidId,
    })).toBeNull()
    await expect(asArchived.mutation(api.learnM4MultimodalStudio.upsertConceptLabCacheEntry, {
      learningVoidId: archived.learningVoidId,
      payloadJson: JSON.stringify(buildConceptLabCachePayload()),
    })).rejects.toThrow(/access denied/i)
  })

  test('executes full E2E round-trip across all 5 surfaces with B2 billing quota, Phase E ladder gate, SM-2, and zero mastery writes', async () => {
    m4Flags.enabled = true
    const t = convexTest(schema, modules)
    const freeSeed = await seedStudioOwner(t, USER_B, { planTier: 'free' })
    const proIdentity = { tokenIdentifier: 'https://m4-studio.example|pro_user', name: 'Pro User', email: 'pro@example.com' }
    const proSeed = await seedStudioOwner(t, proIdentity, { planTier: 'harness_pro' })
    const studioSeed = await seedStudioOwner(t, USER_A, { planTier: 'studio' })

    const asFree = t.withIdentity(USER_B)
    const asPro = t.withIdentity(proIdentity)
    const asStudio = t.withIdentity(USER_A)

    // 1. Authoritative B2 billing audio quota enforcement: Free & Harness Pro denied with zero writes; Studio allowed up to 120 min/mo.
    const freeDenied = await asFree.mutation(api.learnM4MultimodalStudio.upsertMultimodalArtifact, {
      learningVoidId: freeSeed.learningVoidId,
      artifactKind: 'audio_milestone_lecture',
      payloadJson: JSON.stringify(buildAudioLecturePayload({ durationMinutes: 8 })),
    })
    expect(freeDenied).toMatchObject({
      ok: false,
      reason: 'studio_or_media_pack_required',
      audioQuota: { allowed: false, effectiveTier: 'free', upgradeRequired: true },
    })
    expect((await t.run(ctx => ctx.db.get(freeSeed.userDocId)))?.hasLearnM4MultimodalRecords).toBeUndefined()

    const proDenied = await asPro.mutation(api.learnM4MultimodalStudio.upsertMultimodalArtifact, {
      learningVoidId: proSeed.learningVoidId,
      artifactKind: 'audio_milestone_lecture',
      payloadJson: JSON.stringify(buildAudioLecturePayload({ durationMinutes: 8 })),
    })
    expect(proDenied).toMatchObject({
      ok: false,
      reason: 'studio_or_media_pack_required',
      audioQuota: { allowed: false, effectiveTier: 'harness_pro', upgradeRequired: true },
    })

    const studioAudio = await asStudio.mutation(api.learnM4MultimodalStudio.upsertMultimodalArtifact, {
      learningVoidId: studioSeed.learningVoidId,
      artifactKind: 'audio_milestone_lecture',
      payloadJson: JSON.stringify(buildAudioLecturePayload({ lectureId: 'lec-1', durationMinutes: 20 })),
    })
    expect(studioAudio).toMatchObject({
      ok: true,
      awardsMastery: false,
      audioQuota: { allowed: true, reason: 'allowed_studio_included', remainingStudioMinutesAfter: 100 },
    })
    expect((await t.run(ctx => ctx.db.get(studioSeed.userDocId)))?.hasLearnM4MultimodalRecords).toBe(true)

    // Exhaust Studio 120-min monthly allowance (5 more 20-min lectures = 120 min total), then 7th fails closed.
    for (let i = 2; i <= 6; i++) {
      const okRes = await asStudio.mutation(api.learnM4MultimodalStudio.upsertMultimodalArtifact, {
        learningVoidId: studioSeed.learningVoidId,
        artifactKind: 'audio_milestone_lecture',
        payloadJson: JSON.stringify(buildAudioLecturePayload({ lectureId: `lec-${i}`, durationMinutes: 20 })),
      })
      expect(okRes).toMatchObject({ ok: true })
    }
    const studioExhausted = await asStudio.mutation(api.learnM4MultimodalStudio.upsertMultimodalArtifact, {
      learningVoidId: studioSeed.learningVoidId,
      artifactKind: 'audio_milestone_lecture',
      payloadJson: JSON.stringify(buildAudioLecturePayload({ lectureId: 'lec-7', durationMinutes: 5 })),
    })
    expect(studioExhausted).toMatchObject({
      ok: false,
      reason: 'insufficient_media_minutes',
      audioQuota: { allowed: false, remainingStudioMinutes: 0 },
    })

    // 2. Oral teach-back prompt & feedback
    expect(await asStudio.mutation(api.learnM4MultimodalStudio.upsertMultimodalArtifact, {
      learningVoidId: studioSeed.learningVoidId,
      artifactKind: 'oral_teach_back_prompt',
      payloadJson: JSON.stringify(buildOralPromptPayload()),
    })).toMatchObject({ ok: true, awardsMastery: false })

    expect(await asStudio.mutation(api.learnM4MultimodalStudio.recordOralTeachBackFeedback, {
      learningVoidId: studioSeed.learningVoidId,
      payloadJson: JSON.stringify(buildOralFeedbackPayload()),
    })).toMatchObject({ ok: true, awardsMastery: false })

    // 3. Maintenance drills: Phase E Mastery Ladder admits ONLY `independent` & `retained`, rejects `unseen`/`practising`/`needs_review`
    for (const [objId, expectedRung] of [
      [studioSeed.objUnseen, 'unseen'],
      [studioSeed.objPractising, 'practising'],
      [studioSeed.objNeedsReview, 'needs_review'],
    ] as const) {
      const rejected = await asStudio.mutation(api.learnM4MultimodalStudio.upsertMultimodalArtifact, {
        learningVoidId: studioSeed.learningVoidId,
        objectiveId: objId,
        artifactKind: 'maintenance_drill_card',
        payloadJson: JSON.stringify(buildDrillCardPayload({ cardId: `card-${expectedRung}` })),
      })
      expect(rejected).toMatchObject({ ok: false, reason: 'ineligible_mastery_rung', masteryRung: expectedRung })
    }

    expect(await asStudio.mutation(api.learnM4MultimodalStudio.upsertMultimodalArtifact, {
      learningVoidId: studioSeed.learningVoidId,
      objectiveId: studioSeed.objIndependent,
      artifactKind: 'maintenance_drill_card',
      payloadJson: JSON.stringify(buildDrillCardPayload({ cardId: 'card-ind-1', sourceUrl: SOURCE_A })),
      conceptLabel: 'Bayes Odds Updating',
      explanation: 'Posterior odds equal prior odds times the likelihood ratio.',
    })).toMatchObject({ ok: true, awardsMastery: false })

    expect(await asStudio.mutation(api.learnM4MultimodalStudio.upsertMultimodalArtifact, {
      learningVoidId: studioSeed.learningVoidId,
      objectiveId: studioSeed.objRetained,
      artifactKind: 'maintenance_drill_card',
      payloadJson: JSON.stringify(buildDrillCardPayload({ cardId: 'card-ret-1', conceptId: 'cond-indep', masteryRung: 'retained', sourceUrl: SOURCE_B })),
    })).toMatchObject({ ok: true, awardsMastery: false })

    // 4. Active viewing video lesson
    expect(await asStudio.mutation(api.learnM4MultimodalStudio.upsertMultimodalArtifact, {
      learningVoidId: studioSeed.learningVoidId,
      artifactKind: 'active_viewing_video',
      payloadJson: JSON.stringify(buildActiveViewingPayload({ sourceUrl: SOURCE_B })),
    })).toMatchObject({ ok: true, awardsMastery: false })

    // 5. Concept-linked micro-lab cache entry
    expect(await asStudio.mutation(api.learnM4MultimodalStudio.upsertConceptLabCacheEntry, {
      learningVoidId: studioSeed.learningVoidId,
      payloadJson: JSON.stringify(buildConceptLabCachePayload({ sourceUrl: SOURCE_A })),
    })).toMatchObject({ ok: true, awardsMastery: false })

    // Snapshot mastery tables before SM-2 rating to prove ZERO mastery mutation (`awardsMastery: false`).
    const masteryBefore = await t.run(async ctx => ({
      masteryRecords: await ctx.db.query('masteryRecords').take(10),
      masteryAttempts: await ctx.db.query('masteryAttempts').take(10),
      ladderInd: await ctx.db.get(studioSeed.ladderIndependentId),
      ladderRet: await ctx.db.get(studioSeed.ladderRetainedId),
    }))

    const rated = await asStudio.mutation(api.learnM4MultimodalStudio.recordMaintenanceDrillRating, {
      learningVoidId: studioSeed.learningVoidId,
      blueprintRevisionId: studioSeed.blueprintRevisionId,
      objectiveId: studioSeed.objIndependent,
      cardId: 'card-ind-1',
      quality: 4,
    })
    expect(rated).toMatchObject({
      ok: true,
      awardsMastery: false,
      sm2Result: { repetitions: 2, intervalDays: 6, lapsed: false, awardsMastery: false },
    })

    const masteryAfter = await t.run(async ctx => ({
      masteryRecords: await ctx.db.query('masteryRecords').take(10),
      masteryAttempts: await ctx.db.query('masteryAttempts').take(10),
      ladderInd: await ctx.db.get(studioSeed.ladderIndependentId),
      ladderRet: await ctx.db.get(studioSeed.ladderRetainedId),
    }))
    expect(masteryAfter).toEqual(masteryBefore)

    // Full query projects all 5 surfaces cleanly
    const state = await asStudio.query(api.learnM4MultimodalStudio.getMultimodalStudioState, {
      learningVoidId: studioSeed.learningVoidId,
    })
    expect(state).not.toBeNull()
    expect(state!.awardsMastery).toBe(false)
    expect(state!.audioLecture?.availability).toBe('available')
    expect(state!.activeViewingLesson?.availability).toBe('available')
    expect(state!.oralTeachBackPrompt?.availability).toBe('available')
    expect(state!.oralTeachBackFeedback?.availability).toBe('available')
    expect(state!.maintenanceDrillQueue.selectedCards.map(c => c.cardId).sort()).toEqual(['card-ind-1', 'card-ret-1'])
    expect(state!.conceptLabCacheEntries[0]).toMatchObject({
      availability: 'available',
      cacheHitValid: true,
      repeatGenerationCostUsd: 0,
    })

    // Demoting ladder rung to `needs_review` immediately omits card from query & blocks further ratings
    await t.run(async (ctx) => {
      await ctx.db.patch(studioSeed.ladderIndependentId, { rung: 'needs_review', liveReadiness: false })
    })
    const stateAfterDemote = await asStudio.query(api.learnM4MultimodalStudio.getMultimodalStudioState, {
      learningVoidId: studioSeed.learningVoidId,
    })
    expect(stateAfterDemote!.maintenanceDrillQueue.selectedCards.map(c => c.cardId)).toEqual(['card-ret-1'])
    expect(await asStudio.mutation(api.learnM4MultimodalStudio.recordMaintenanceDrillRating, {
      learningVoidId: studioSeed.learningVoidId,
      blueprintRevisionId: studioSeed.blueprintRevisionId,
      objectiveId: studioSeed.objIndependent,
      cardId: 'card-ind-1',
      quality: 4,
    })).toMatchObject({ ok: false, reason: 'ineligible_mastery_rung', masteryRung: 'needs_review' })
  })

  test('enforces live canonical rights-withdrawal suppression across affected surfaces while preserving unaffected surfaces (G-01 / Invariant #2)', async () => {
    m4Flags.enabled = true
    const t = convexTest(schema, modules)
    const seeded = await seedStudioOwner(t, USER_A, { planTier: 'studio' })
    const asA = t.withIdentity(USER_A)

    // Seed Source A surfaces (audio lecture, oral prompt/feedback, drill card A, concept lab cache A)
    // AND Source B surfaces (active viewing video, drill card B)
    await asA.mutation(api.learnM4MultimodalStudio.upsertMultimodalArtifact, {
      learningVoidId: seeded.learningVoidId,
      artifactKind: 'audio_milestone_lecture',
      payloadJson: JSON.stringify(buildAudioLecturePayload({ sourceUrl: SOURCE_A })),
    })
    await asA.mutation(api.learnM4MultimodalStudio.upsertMultimodalArtifact, {
      learningVoidId: seeded.learningVoidId,
      artifactKind: 'oral_teach_back_prompt',
      payloadJson: JSON.stringify(buildOralPromptPayload({ sourceUrl: SOURCE_A })),
    })
    await asA.mutation(api.learnM4MultimodalStudio.recordOralTeachBackFeedback, {
      learningVoidId: seeded.learningVoidId,
      payloadJson: JSON.stringify(buildOralFeedbackPayload({ sourceUrl: SOURCE_A })),
    })
    await asA.mutation(api.learnM4MultimodalStudio.upsertMultimodalArtifact, {
      learningVoidId: seeded.learningVoidId,
      objectiveId: seeded.objIndependent,
      artifactKind: 'maintenance_drill_card',
      payloadJson: JSON.stringify(buildDrillCardPayload({ cardId: 'card-a', sourceUrl: SOURCE_A })),
    })
    await asA.mutation(api.learnM4MultimodalStudio.upsertMultimodalArtifact, {
      learningVoidId: seeded.learningVoidId,
      objectiveId: seeded.objRetained,
      artifactKind: 'maintenance_drill_card',
      payloadJson: JSON.stringify(buildDrillCardPayload({ cardId: 'card-b', conceptId: 'cond-indep', masteryRung: 'retained', sourceUrl: SOURCE_B })),
    })
    await asA.mutation(api.learnM4MultimodalStudio.upsertMultimodalArtifact, {
      learningVoidId: seeded.learningVoidId,
      artifactKind: 'active_viewing_video',
      payloadJson: JSON.stringify(buildActiveViewingPayload({ sourceUrl: SOURCE_B })),
    })
    await asA.mutation(api.learnM4MultimodalStudio.upsertConceptLabCacheEntry, {
      learningVoidId: seeded.learningVoidId,
      payloadJson: JSON.stringify(buildConceptLabCachePayload({ sourceUrl: SOURCE_A })),
    })

    // Canonically withdraw Source A ONLY in phaseGSharedPublicSources!
    await t.run(async (ctx) => {
      await withdrawObservedPublicAccess(ctx, {
        urls: [SOURCE_A],
        reason: 'noarchive',
        now: BASE_TIME + 5_000,
      })
    })

    const state = await asA.query(api.learnM4MultimodalStudio.getMultimodalStudioState, {
      learningVoidId: seeded.learningVoidId,
    })
    expect(state).not.toBeNull()
    expect(state!.withdrawnSourceDetected).toBe(true)

    // Every Source A surface is immediately suppressed with zero leaked text or URLs
    expect(state!.audioLecture).toMatchObject({
      availability: 'source_withdrawn_suppressed',
      summary: null,
      audioUrl: null,
      transcriptSegments: [],
      accessibleTranscriptText: null,
      sourceDependencies: [],
    })
    expect(state!.oralTeachBackPrompt).toMatchObject({
      availability: 'source_withdrawn_suppressed',
      prompt: null,
      sourceDependencies: [],
    })
    expect(state!.oralTeachBackFeedback).toMatchObject({
      availability: 'source_withdrawn_suppressed',
      transcriptExcerpt: null,
      conceptCoverageNotes: [],
      sourceDependencies: [],
    })
    expect(state!.conceptLabCacheEntries[0]).toMatchObject({
      availability: 'source_withdrawn_suppressed',
      cacheHitValid: false,
      invalidatedByRightsWithdrawal: true,
      template: null,
    })
    expect(state!.maintenanceDrillQueue.selectedCards.map(c => c.cardId)).toEqual(['card-b'])
    expect(state!.maintenanceDrillQueue.excludedReasons).toContainEqual({
      cardId: 'card-a',
      conceptId: 'base-rate-dominance',
      reason: 'source_withdrawn_suppressed',
    })

    // Unaffected Source B surface remains fully available
    expect(state!.activeViewingLesson).toMatchObject({
      availability: 'available',
      title: 'Visual Odds Updating Walkthrough',
    })

    // Zero withdrawn URL or transcript leakage anywhere in serialized state
    const serialized = JSON.stringify(state)
    expect(serialized).not.toContain(SOURCE_A)
    expect(serialized).not.toContain('A sensitive test on a rare condition')
    expect(serialized).not.toContain('ninety-nine percent of people are unaffected')

    // Writes referencing withdrawn Source A (including uppercase / :443 / query variant) fail closed with ZERO writes
    expect(await asA.mutation(api.learnM4MultimodalStudio.upsertMultimodalArtifact, {
      learningVoidId: seeded.learningVoidId,
      artifactKind: 'audio_milestone_lecture',
      payloadJson: JSON.stringify(buildAudioLecturePayload({
        lectureId: 'lec-new-withdrawn',
        sourceUrl: 'https://OPENSTAX.ORG:443/details/books/introductory-statistics-2e/?ref=ch3',
      })),
    })).toMatchObject({ ok: false, reason: 'source_withdrawn_suppressed' })

    expect(await asA.mutation(api.learnM4MultimodalStudio.recordMaintenanceDrillRating, {
      learningVoidId: seeded.learningVoidId,
      blueprintRevisionId: seeded.blueprintRevisionId,
      objectiveId: seeded.objIndependent,
      cardId: 'card-a',
      quality: 4,
    })).toMatchObject({ ok: false, reason: 'source_withdrawn_suppressed' })
  })

  test('rejects Learn Standard #20 disclosures pre-DB across primary and companion fields (G-03)', async () => {
    m4Flags.enabled = true
    const t = convexTest(schema, modules)
    const seeded = await seedStudioOwner(t, USER_A, { planTier: 'studio' })
    const asA = t.withIdentity(USER_A)

    // Forbidden key inside payload
    await expect(asA.mutation(api.learnM4MultimodalStudio.upsertMultimodalArtifact, {
      learningVoidId: seeded.learningVoidId,
      artifactKind: 'audio_milestone_lecture',
      payloadJson: JSON.stringify(buildAudioLecturePayload({ extra: { rubricSnapshot: 'secret rubric' } })),
    })).rejects.toThrow(/Learn Standard #20/i)

    // Forbidden disclosure prose inside companion explanation
    await expect(asA.mutation(api.learnM4MultimodalStudio.upsertMultimodalArtifact, {
      learningVoidId: seeded.learningVoidId,
      objectiveId: seeded.objIndependent,
      artifactKind: 'maintenance_drill_card',
      payloadJson: JSON.stringify(buildDrillCardPayload()),
      explanation: 'The correct answer is to multiply prior odds by the likelihood ratio.',
    })).rejects.toThrow(/Learn Standard #20/i)

    // Confirm zero rows written and marker unstamped
    const after = await t.run(async ctx => ({
      artifacts: (await ctx.db.query('learnM4MultimodalArtifacts').take(5)).length,
      drills: (await ctx.db.query('learnM4MaintenanceDrillStates').take(5)).length,
      marker: (await ctx.db.get(seeded.userDocId))?.hasLearnM4MultimodalRecords,
    }))
    expect(after).toEqual({ artifacts: 0, drills: 0, marker: undefined })
  })

  test('exports strictly redacted metadata with live withdrawal flags and drains all owner tables on account deletion even post-rollback (G-05)', async () => {
    m4Flags.enabled = true
    const t = convexTest(schema, modules)
    const seededA = await seedStudioOwner(t, USER_A, { planTier: 'studio' })
    const seededB = await seedStudioOwner(t, USER_B, { planTier: 'studio' })
    const asA = t.withIdentity(USER_A)
    const asB = t.withIdentity(USER_B)

    await asA.mutation(api.learnM4MultimodalStudio.upsertMultimodalArtifact, {
      learningVoidId: seededA.learningVoidId,
      artifactKind: 'audio_milestone_lecture',
      payloadJson: JSON.stringify(buildAudioLecturePayload({ sourceUrl: SOURCE_A })),
    })
    await asA.mutation(api.learnM4MultimodalStudio.upsertMultimodalArtifact, {
      learningVoidId: seededA.learningVoidId,
      objectiveId: seededA.objIndependent,
      artifactKind: 'maintenance_drill_card',
      payloadJson: JSON.stringify(buildDrillCardPayload({ sourceUrl: SOURCE_A })),
      explanation: 'Private companion study note.',
    })
    await asA.mutation(api.learnM4MultimodalStudio.upsertConceptLabCacheEntry, {
      learningVoidId: seededA.learningVoidId,
      payloadJson: JSON.stringify(buildConceptLabCachePayload({ sourceUrl: SOURCE_A })),
    })
    await asB.mutation(api.learnM4MultimodalStudio.upsertMultimodalArtifact, {
      learningVoidId: seededB.learningVoidId,
      artifactKind: 'active_viewing_video',
      payloadJson: JSON.stringify(buildActiveViewingPayload({ sourceUrl: SOURCE_B })),
    })

    // Withdraw Source A and roll capability flags back to OFF!
    await t.run(async (ctx) => {
      await withdrawObservedPublicAccess(ctx, { urls: [SOURCE_A], reason: 'noarchive', now: BASE_TIME + 5_000 })
    })
    m4Flags.enabled = false

    // Metadata export detects marker even post-rollback and exports strictly redacted metadata
    const metaA = await asA.query(api.dataExport.getExportMetadata, {})
    expect(metaA.m4MultimodalCollections).toEqual(expect.arrayContaining([
      'learnM4MultimodalArtifacts',
      'learnM4MaintenanceDrillStates',
      'learnM4ConceptLabCache',
    ]))

    const authorizationId = await authorizeExport(asA)
    for (const collection of LEARN_M4_MULTIMODAL_OWNER_COLLECTIONS) {
      const page = await asA.query(api.dataExport.getUserDataPage, {
        collection,
        authorizationId,
        paginationOpts: { cursor: null, numItems: 8 },
      })
      expect(page.page).toHaveLength(1)
      const serialized = JSON.stringify(page.page[0])
      expect(page.page[0]).toMatchObject({
        awardsMastery: false,
        availability: 'source_withdrawn_suppressed',
      })
      expect(serialized).not.toContain(SOURCE_A)
      expect(serialized).not.toContain('payloadJson')
      expect(serialized).not.toContain('A sensitive test on a rare condition')
      expect(serialized).not.toContain('Private companion study note.')
    }

    // Account deletion drain deletes all 3 tables for User A even with flags OFF, leaving User B intact
    await t.run(async (ctx) => {
      while (await drainLearnM4MultimodalForAccountDeletion(ctx, USER_A.tokenIdentifier, 2) > 0) {
        // continue draining bounded batches
      }
    })

    const remaining = await t.run(async ctx => ({
      aArtifacts: (await ctx.db.query('learnM4MultimodalArtifacts').withIndex('by_userId', q => q.eq('userId', USER_A.tokenIdentifier)).take(5)).length,
      aDrills: (await ctx.db.query('learnM4MaintenanceDrillStates').withIndex('by_userId', q => q.eq('userId', USER_A.tokenIdentifier)).take(5)).length,
      aCache: (await ctx.db.query('learnM4ConceptLabCache').withIndex('by_userId', q => q.eq('userId', USER_A.tokenIdentifier)).take(5)).length,
      bArtifacts: (await ctx.db.query('learnM4MultimodalArtifacts').withIndex('by_userId', q => q.eq('userId', USER_B.tokenIdentifier)).take(5)).length,
    }))
    expect(remaining).toEqual({ aArtifacts: 0, aDrills: 0, aCache: 0, bArtifacts: 1 })
  }, 15_000)

  test('enforces G-08 revision-scoped bounded reads, per-void caps, tombstoned/missing users, and revoked Studio billing', async () => {
    const t = convexTest(schema, modules)
    const seeded = await seedStudioOwner(t, USER_A, { planTier: 'studio' })
    m4Flags.enabled = true
    const asA = t.withIdentity(USER_A)

    // 1. Seed > maxArtifactsPerVoid historical rows on an OLD blueprint revision and verify active revision STILL reads cleanly (G-08).
    await t.run(async (ctx) => {
      const oldRevId = await ctx.db.insert('learnBlueprintRevisions', {
        userId: USER_A.tokenIdentifier,
        learningVoidId: seeded.learningVoidId,
        blueprintId: seeded.blueprintId,
        revision: 0,
        recordRevision: 1,
        status: 'superseded',
        sourcePolicy: 'folder_plus_web',
        createdAt: BASE_TIME - 10_000,
        updatedAt: BASE_TIME - 10_000,
      })
      for (let i = 0; i < 26; i++) {
        await ctx.db.insert('learnM4MultimodalArtifacts', {
          userId: USER_A.tokenIdentifier,
          learningVoidId: seeded.learningVoidId,
          blueprintRevisionId: oldRevId,
          storageVersion: 'learn-v2.m4-multimodal-storage.v1',
          contractVersion: LEARN_M4_MULTIMODAL_CONTRACT_VERSION,
          artifactKind: 'oral_teach_back_prompt',
          artifactKey: `old-prompt-${i}`,
          conceptIds: ['bayes-theorem'],
          provenanceTier: 'T0',
          rightsDependent: true,
          sourceCanonicalUrls: [SOURCE_A],
          payloadJson: JSON.stringify(buildOralPromptPayload({ promptId: `old-prompt-${i}` })),
          awardsMastery: false,
          revision: 1,
          createdAt: BASE_TIME - 10_000 + i,
          updatedAt: BASE_TIME - 10_000 + i,
        })
      }
    })

    // Active revision query must NOT false-overflow from historical revision rows!
    const activeState = await asA.query(api.learnM4MultimodalStudio.getMultimodalStudioState, {
      learningVoidId: seeded.learningVoidId,
    })
    expect(activeState).not.toBeNull()
    expect(activeState?.oralTeachBackPrompts).toHaveLength(0)

    // Void-wide cap MUST reject inserting new artifacts when void already holds >= maxArtifactsPerVoid rows.
    const capBlocked = await asA.mutation(api.learnM4MultimodalStudio.upsertMultimodalArtifact, {
      learningVoidId: seeded.learningVoidId,
      artifactKind: 'oral_teach_back_prompt',
      payloadJson: JSON.stringify(buildOralPromptPayload({ promptId: 'new-over-cap' })),
    })
    expect(capBlocked).toEqual({ ok: false, enabled: true, reason: 'void_artifact_cap_exceeded' })

    // 2. Revoking Studio billing entitlement immediately blocks new audio lecture creation on a clean void.
    const cleanVoid = await seedStudioOwner(t, USER_B, { planTier: 'studio' })
    const asB = t.withIdentity(USER_B)
    await t.run(async (ctx) => {
      const sub = await ctx.db.query('learnM3BillingSubscriptions').withIndex('by_user', q => q.eq('userId', cleanVoid.userDocId)).first()
      if (sub) await ctx.db.patch(sub._id, { status: 'canceled_immediately', revokedAt: BASE_TIME + 100 })
    })
    const revokedAudio = await asB.mutation(api.learnM4MultimodalStudio.upsertMultimodalArtifact, {
      learningVoidId: cleanVoid.learningVoidId,
      artifactKind: 'audio_milestone_lecture',
      payloadJson: JSON.stringify(buildAudioLecturePayload({ lectureId: 'revoked-tier-lec', sourceUrl: SOURCE_B })),
    })
    expect(revokedAudio).toMatchObject({ ok: false, enabled: true, reason: 'studio_or_media_pack_required' })

    // 3. Tombstoned user fails closed with LearnAccessError.
    await t.run(async (ctx) => {
      await ctx.db.insert('accountDeletionJobs', {
        userId: USER_B.tokenIdentifier,
        status: 'active',
        phase: 'learnV2',
        startedAt: BASE_TIME + 200,
        updatedAt: BASE_TIME + 200,
      })
    })
    await expect(asB.query(api.learnM4MultimodalStudio.getMultimodalStudioState, {
      learningVoidId: cleanVoid.learningVoidId,
    })).rejects.toThrow(/Learn V2 access denied|account deletion/i)

    // 4. Authenticated caller with missing `users` row fails closed.
    const ghost = t.withIdentity({ subject: 'ghost-sub', tokenIdentifier: 'ghost-token', name: 'Ghost', email: 'ghost@example.com' })
    await expect(ghost.query(api.learnM4MultimodalStudio.getMultimodalStudioState, {
      learningVoidId: seeded.learningVoidId,
    })).rejects.toThrow(/Learn V2 access denied|owner user record/i)
  })

  test('fails closed across learnResponseEvidenceLinks, source_excerpt, purged folder_document snapshots, and legacy sourceSnapshotIdsJson (P1 #1)', async () => {
    m4Flags.enabled = true
    const t = convexTest(schema, modules)
    const seeded = await seedStudioOwner(t, USER_A, { planTier: 'studio' })
    const asA = t.withIdentity(USER_A)

    // Seed two clean maintenance drill cards backed by unaffected SOURCE_B on objIndependent & objRetained
    expect(await asA.mutation(api.learnM4MultimodalStudio.upsertMultimodalArtifact, {
      learningVoidId: seeded.learningVoidId,
      objectiveId: seeded.objIndependent,
      artifactKind: 'maintenance_drill_card',
      payloadJson: JSON.stringify(buildDrillCardPayload({ cardId: 'card-link-withdrawn', sourceUrl: SOURCE_B })),
    })).toMatchObject({ ok: true })
    expect(await asA.mutation(api.learnM4MultimodalStudio.upsertMultimodalArtifact, {
      learningVoidId: seeded.learningVoidId,
      objectiveId: seeded.objRetained,
      artifactKind: 'maintenance_drill_card',
      payloadJson: JSON.stringify(buildDrillCardPayload({ cardId: 'card-excerpt-purged', conceptId: 'cond-indep', masteryRung: 'retained', sourceUrl: SOURCE_B })),
    })).toMatchObject({ ok: true })

    // 1. Wire objIndependent's Phase E independentBasis ONLY via learnResponseEvidenceLinks -> public snapshot of SOURCE_A
    //    (ZERO learnMasteryLadderDependencies, ZERO invalidation sweep yet!)
    const { folderSnapId, legacyAttemptId, webSnapId } = await t.run(async (ctx) => {
      const m = await seedMeasurementStorage(ctx, USER_A.tokenIdentifier)
      const responseTemplate = (await ctx.db.get(m.rows.learnResponses))!
      const { _id: _respId, _creationTime: _respCreated, ...respRest } = responseTemplate
      if (!('contextPins' in respRest) || respRest.contextPins.kind !== 'session') {
        throw new Error('Expected session-scoped response fixture')
      }
      const submissionId = await ctx.db.insert('learnResponses', {
        ...respRest,
        learningVoidId: seeded.learningVoidId,
        blueprintRevisionId: seeded.blueprintRevisionId,
        objectiveId: seeded.objIndependent,
      })
      const webIdentityId = await ctx.db.insert('learnSourceIdentities', {
        userId: USER_A.tokenIdentifier,
        learningVoidId: seeded.learningVoidId,
        origin: 'open_database',
        externalKey: 'ext-source-a',
        canonicalUrl: SOURCE_A,
        publicLocator: SOURCE_A,
      })
      const webSnapId = await ctx.db.insert('learnSourceSnapshots', {
        userId: USER_A.tokenIdentifier,
        sourceIdentityId: webIdentityId,
        learningVoidId: seeded.learningVoidId,
        revision: 1,
        status: 'user_accepted',
        effectiveStatus: 'user_accepted',
        rightsStatus: 'permitted',
        contentHash: 'sha256:source-a-live-digest',
        publicLocator: SOURCE_A,
        privateLocator: SOURCE_A,
        createdAt: BASE_TIME,
      })
      const attemptIndId = await ctx.db.insert('masteryAttempts', {
        userId: USER_A.tokenIdentifier,
        blueprintRevisionId: seeded.blueprintRevisionId,
        objectiveId: seeded.objIndependent,
        submissionId,
        kind: 'independent_application',
        attemptedAt: BASE_TIME - 10_000,
        idempotencyKey: 'att-ind-evidence-link',
        serverScorePercent: 92,
        response: 'Prior odds times likelihood ratio.',
        usedHint: false,
        usedReveal: false,
        allEssentialCriteriaMet: true,
        masteryStateBefore: 'guided',
        masteryStateAfter: 'independent',
      })
      await ctx.db.insert('learnResponseEvidenceLinks', {
        storageVersion: 'learn-v2.measurement-storage.v1',
        userId: USER_A.tokenIdentifier,
        learningVoidId: seeded.learningVoidId,
        submissionId,
        aggregate: { learningVoidId: seeded.learningVoidId },
        evidenceStatus: 'available',
        dependency: {
          kind: 'snapshot',
          sourceSnapshotId: webSnapId,
          sourceSnapshotRevision: 1,
          sourceRecordRevision: 1,
          supportManifestDigest: 'sha256:manifest-m4-p1-1',
        },
        createdAt: BASE_TIME - 10_000,
      })
      await ctx.db.patch(seeded.ladderIndependentId, {
        independentBasis: [{
          attemptId: attemptIndId,
          submissionId,
          caseId: m.rows.learnAssessmentCases,
          acceptedAtUtcMs: BASE_TIME - 10_000,
          scoreCommittedAtUtcMs: BASE_TIME - 9_000,
          sequence: 1,
        }],
      })

      // 2. Wire objRetained's learnMasteryLadderDependencies via source_excerpt -> folder_document snapshot
      const folderIdentityId = await ctx.db.insert('learnSourceIdentities', {
        userId: USER_A.tokenIdentifier,
        learningVoidId: seeded.learningVoidId,
        origin: 'folder_document',
        externalKey: 'folder-doc-1',
        privateLocator: 'r2://private/notes.pdf',
      })
      const folderSnapId = await ctx.db.insert('learnSourceSnapshots', {
        userId: USER_A.tokenIdentifier,
        sourceIdentityId: folderIdentityId,
        learningVoidId: seeded.learningVoidId,
        revision: 1,
        status: 'user_accepted',
        effectiveStatus: 'user_accepted',
        rightsStatus: 'permitted',
        createdAt: BASE_TIME,
      })
      const excerptId = await ctx.db.insert('learnSourceExcerpts', {
        userId: USER_A.tokenIdentifier,
        sourceSnapshotId: folderSnapId,
        locator: 'page:4',
        rightsStatus: 'permitted',
      })
      await ctx.db.insert('learnMasteryLadderDependencies', {
        userId: USER_A.tokenIdentifier,
        ladderRecordId: seeded.ladderRetainedId,
        learningVoidId: seeded.learningVoidId,
        dependencyKind: 'source_excerpt',
        sourceExcerptId: excerptId,
        pinnedRevision: 1,
        createdAt: BASE_TIME - 10_000,
      })

      // Also create a legacy attempt (no evidence links) on objUnseen? Use a separate objective later for legacy pin check.
      const legacyAttemptId = attemptIndId
      return { folderSnapId, legacyAttemptId, webSnapId }
    })

    // Sanity check: while both sources are live, both drill cards are selectable and ratable
    const stateBefore = await asA.query(api.learnM4MultimodalStudio.getMultimodalStudioState, {
      learningVoidId: seeded.learningVoidId,
    })
    expect(stateBefore!.maintenanceDrillQueue.selectedCards.map(c => c.cardId).sort()).toEqual(['card-excerpt-purged', 'card-link-withdrawn'])

    // Withdraw SOURCE_A canonically (NO invalidation sweep on learnResponseEvidenceLinks or ladderRecord!)
    // AND purge the folder_document snapshot locally (evidencePurgedAt set, NOT a web source!)
    await t.run(async (ctx) => {
      await withdrawObservedPublicAccess(ctx, { urls: [SOURCE_A], reason: 'noarchive', now: BASE_TIME + 5_000 })
      await ctx.db.patch(folderSnapId, { evidencePurgedAt: BASE_TIME + 5_000, status: 'unavailable', effectiveStatus: 'unavailable' })
    })

    // ALL THREE surfaces must fail closed immediately for BOTH objectives!
    const stateAfter = await asA.query(api.learnM4MultimodalStudio.getMultimodalStudioState, {
      learningVoidId: seeded.learningVoidId,
    })
    expect(stateAfter!.maintenanceDrillQueue.selectedCards).toEqual([])
    expect(stateAfter!.maintenanceDrillQueue.excludedReasons).toEqual(expect.arrayContaining([
      { cardId: 'card-link-withdrawn', conceptId: 'base-rate-dominance', reason: 'source_withdrawn_suppressed' },
      { cardId: 'card-excerpt-purged', conceptId: 'cond-indep', reason: 'source_withdrawn_suppressed' },
    ]))

    expect(await asA.mutation(api.learnM4MultimodalStudio.upsertMultimodalArtifact, {
      learningVoidId: seeded.learningVoidId,
      objectiveId: seeded.objIndependent,
      artifactKind: 'maintenance_drill_card',
      payloadJson: JSON.stringify(buildDrillCardPayload({ cardId: 'card-link-new', sourceUrl: SOURCE_B })),
    })).toMatchObject({ ok: false, reason: 'source_withdrawn_suppressed' })

    expect(await asA.mutation(api.learnM4MultimodalStudio.upsertMultimodalArtifact, {
      learningVoidId: seeded.learningVoidId,
      objectiveId: seeded.objRetained,
      artifactKind: 'maintenance_drill_card',
      payloadJson: JSON.stringify(buildDrillCardPayload({ cardId: 'card-excerpt-new', conceptId: 'cond-indep', masteryRung: 'retained', sourceUrl: SOURCE_B })),
    })).toMatchObject({ ok: false, reason: 'source_withdrawn_suppressed' })

    expect(await asA.mutation(api.learnM4MultimodalStudio.recordMaintenanceDrillRating, {
      learningVoidId: seeded.learningVoidId,
      blueprintRevisionId: seeded.blueprintRevisionId,
      objectiveId: seeded.objIndependent,
      cardId: 'card-link-withdrawn',
      quality: 4,
    })).toMatchObject({ ok: false, reason: 'source_withdrawn_suppressed' })

    expect(await asA.mutation(api.learnM4MultimodalStudio.recordMaintenanceDrillRating, {
      learningVoidId: seeded.learningVoidId,
      blueprintRevisionId: seeded.blueprintRevisionId,
      objectiveId: seeded.objRetained,
      cardId: 'card-excerpt-purged',
      quality: 4,
    })).toMatchObject({ ok: false, reason: 'source_withdrawn_suppressed' })

    // 3. Remove learnResponseEvidenceLinks and verify legacy masteryAttempts.sourceSnapshotIdsJson STILL fails closed!
    await t.run(async (ctx) => {
      const links = await ctx.db.query('learnResponseEvidenceLinks').take(10)
      for (const link of links) await ctx.db.delete(link._id)
      await ctx.db.patch(legacyAttemptId, { sourceSnapshotIdsJson: JSON.stringify([String(webSnapId)]) })
    })
    expect(await asA.mutation(api.learnM4MultimodalStudio.recordMaintenanceDrillRating, {
      learningVoidId: seeded.learningVoidId,
      blueprintRevisionId: seeded.blueprintRevisionId,
      objectiveId: seeded.objIndependent,
      cardId: 'card-link-withdrawn',
      quality: 4,
    })).toMatchObject({ ok: false, reason: 'source_withdrawn_suppressed' })
  })

  test('propagates parent T0 oral_teach_back_prompt withdrawal into T2 child oral_teach_back_feedback on read AND owner export (P1 #2)', async () => {
    m4Flags.enabled = true
    const t = convexTest(schema, modules)
    const seeded = await seedStudioOwner(t, USER_A, { planTier: 'studio' })
    const asA = t.withIdentity(USER_A)

    // Create a T0 prompt backed by SOURCE_A and attach a T2 feedback (provenanceTier: 'T2', rightsDependent: false, sourceDependencies: [])
    expect(await asA.mutation(api.learnM4MultimodalStudio.upsertMultimodalArtifact, {
      learningVoidId: seeded.learningVoidId,
      artifactKind: 'oral_teach_back_prompt',
      payloadJson: JSON.stringify(buildOralPromptPayload({ promptId: 'speak-prompt-t0', sourceUrl: SOURCE_A })),
    })).toMatchObject({ ok: true })

    const t2Feedback = {
      ...buildOralFeedbackPayload({ feedbackId: 'speak-fb-t2', promptId: 'speak-prompt-t0' }),
      provenanceTier: 'T2' as const,
      rightsDependent: false,
      sourceDependencies: [],
      transcriptExcerpt: 'Sensitive learner spoken explanation citing base rates.',
      conceptCoverageNotes: ['Covered prior odds clearly without prompt cues.'],
      followUpPrompt: 'How does prevalence alter posterior odds when sensitivity drops?',
    }
    expect(await asA.mutation(api.learnM4MultimodalStudio.recordOralTeachBackFeedback, {
      learningVoidId: seeded.learningVoidId,
      payloadJson: JSON.stringify(t2Feedback),
    })).toMatchObject({ ok: true })

    // Verify stored feedback row inherited parent's sourceCanonicalUrls and rightsDependent: true
    const storedBefore = await t.run(ctx =>
      ctx.db.query('learnM4MultimodalArtifacts')
        .withIndex('by_userId_and_learningVoidId_and_artifactKind_and_artifactKey', q =>
          q.eq('userId', USER_A.tokenIdentifier).eq('learningVoidId', seeded.learningVoidId).eq('artifactKind', 'oral_teach_back_feedback').eq('artifactKey', 'speak-fb-t2'),
        )
        .unique(),
    )
    expect(storedBefore?.sourceCanonicalUrls).toContain(SOURCE_A)
    expect(storedBefore?.rightsDependent).toBe(true)

    // Withdraw SOURCE_A canonically
    await t.run(async (ctx) => {
      await withdrawObservedPublicAccess(ctx, { urls: [SOURCE_A], reason: 'noarchive', now: BASE_TIME + 5_000 })
    })

    // (a) Read projection suppresses T2 feedback with zero transcriptExcerpt / conceptCoverageNotes / followUpPrompt leakage
    const state = await asA.query(api.learnM4MultimodalStudio.getMultimodalStudioState, {
      learningVoidId: seeded.learningVoidId,
    })
    expect(state!.oralTeachBackPrompt).toMatchObject({ availability: 'source_withdrawn_suppressed', prompt: null })
    expect(state!.oralTeachBackFeedback).toMatchObject({
      feedbackId: 'speak-fb-t2',
      availability: 'source_withdrawn_suppressed',
      intelligibilityBand: null,
      organizationBand: null,
      conceptCoverageNotes: [],
      followUpPrompt: null,
      transcriptExcerpt: null,
      sourceDependencies: [],
    })
    const serialized = JSON.stringify(state)
    expect(serialized).not.toContain('Sensitive learner spoken explanation')
    expect(serialized).not.toContain('Covered prior odds clearly')
    expect(serialized).not.toContain('How does prevalence alter posterior odds')

    // (b) Owner dataExport marks the T2 feedback row source_withdrawn_suppressed even post-rollback!
    m4Flags.enabled = false
    const authorizationId = await authorizeExport(asA)
    const exported = await asA.query(api.dataExport.getUserDataPage, {
      collection: 'learnM4MultimodalArtifacts',
      authorizationId,
      paginationOpts: { cursor: null, numItems: 10 },
    })
    const exportedFeedback = exported.page.find((row: Record<string, unknown>) => row.artifactKind === 'oral_teach_back_feedback')
    expect(exportedFeedback).toMatchObject({
      artifactKind: 'oral_teach_back_feedback',
      artifactKey: 'speak-fb-t2',
      availability: 'source_withdrawn_suppressed',
      rightsDependent: true,
    })
  })

  test('enforces revision-scoped maintenance drill cardId uniqueness across objectives while keeping getMultimodalStudioState healthy (P1 #3)', async () => {
    m4Flags.enabled = true
    const t = convexTest(schema, modules)
    const seeded = await seedStudioOwner(t, USER_A, { planTier: 'studio' })
    const asA = t.withIdentity(USER_A)

    expect(await asA.mutation(api.learnM4MultimodalStudio.upsertMultimodalArtifact, {
      learningVoidId: seeded.learningVoidId,
      objectiveId: seeded.objIndependent,
      artifactKind: 'maintenance_drill_card',
      payloadJson: JSON.stringify(buildDrillCardPayload({ cardId: 'card-unique-1', sourceUrl: SOURCE_B })),
    })).toMatchObject({ ok: true, artifactKey: 'card-unique-1', revision: 1 })

    // Re-upserting the SAME cardId on the SAME objective updates cleanly
    expect(await asA.mutation(api.learnM4MultimodalStudio.upsertMultimodalArtifact, {
      learningVoidId: seeded.learningVoidId,
      objectiveId: seeded.objIndependent,
      artifactKind: 'maintenance_drill_card',
      payloadJson: JSON.stringify(buildDrillCardPayload({ cardId: 'card-unique-1', sourceUrl: SOURCE_B })),
    })).toMatchObject({ ok: true, artifactKey: 'card-unique-1', revision: 2 })

    // Inserting the SAME cardId on a DIFFERENT objective in the same blueprintRevisionId MUST reject fail-closed!
    await expect(asA.mutation(api.learnM4MultimodalStudio.upsertMultimodalArtifact, {
      learningVoidId: seeded.learningVoidId,
      objectiveId: seeded.objRetained,
      artifactKind: 'maintenance_drill_card',
      payloadJson: JSON.stringify(buildDrillCardPayload({ cardId: 'card-unique-1', conceptId: 'cond-indep', masteryRung: 'retained', sourceUrl: SOURCE_B })),
    })).rejects.toThrow(/Duplicate maintenance drill cardId in this blueprint revision/i)

    // Query remains completely healthy
    const state = await asA.query(api.learnM4MultimodalStudio.getMultimodalStudioState, {
      learningVoidId: seeded.learningVoidId,
    })
    expect(state!.maintenanceDrillQueue.selectedCards.map(c => c.cardId)).toEqual(['card-unique-1'])
  })

  test('updates existing oral_teach_back_feedback cleanly across blueprint revisions R1 -> R2 without cross-revision leakage (P2 #4)', async () => {
    m4Flags.enabled = true
    const t = convexTest(schema, modules)
    const seeded = await seedStudioOwner(t, USER_A, { planTier: 'studio' })
    const asA = t.withIdentity(USER_A)

    // Seed prompt + feedback on R1
    expect(await asA.mutation(api.learnM4MultimodalStudio.upsertMultimodalArtifact, {
      learningVoidId: seeded.learningVoidId,
      blueprintRevisionId: seeded.blueprintRevisionId,
      artifactKind: 'oral_teach_back_prompt',
      payloadJson: JSON.stringify(buildOralPromptPayload({ promptId: 'speak-prompt-r1', sourceUrl: SOURCE_B })),
    })).toMatchObject({ ok: true })
    expect(await asA.mutation(api.learnM4MultimodalStudio.recordOralTeachBackFeedback, {
      learningVoidId: seeded.learningVoidId,
      blueprintRevisionId: seeded.blueprintRevisionId,
      payloadJson: JSON.stringify({
        ...buildOralFeedbackPayload({ feedbackId: 'speak-fb-shared', promptId: 'speak-prompt-r1', sourceUrl: SOURCE_B }),
        transcriptExcerpt: 'Revision one oral explanation.',
      }),
    })).toMatchObject({ ok: true, revision: 1 })

    // Create blueprint revision R2 and make it active
    const rev2Id = await t.run(async (ctx) => {
      await ctx.db.patch(seeded.blueprintRevisionId, { status: 'superseded' })
      const nextRevId = await ctx.db.insert('learnBlueprintRevisions', {
        userId: USER_A.tokenIdentifier,
        blueprintId: seeded.blueprintId,
        learningVoidId: seeded.learningVoidId,
        revision: 2,
        recordRevision: 1,
        status: 'active',
        sourcePolicy: 'folder_plus_web',
        createdAt: BASE_TIME + 1_000,
        updatedAt: BASE_TIME + 1_000,
      })
      await ctx.db.patch(seeded.learningVoidId, { activeBlueprintRevisionId: nextRevId })
      return nextRevId
    })

    // Seed R2 prompt and update the same feedbackId on R2
    expect(await asA.mutation(api.learnM4MultimodalStudio.upsertMultimodalArtifact, {
      learningVoidId: seeded.learningVoidId,
      blueprintRevisionId: rev2Id,
      artifactKind: 'oral_teach_back_prompt',
      payloadJson: JSON.stringify(buildOralPromptPayload({ promptId: 'speak-prompt-r2', sourceUrl: SOURCE_B })),
    })).toMatchObject({ ok: true })
    expect(await asA.mutation(api.learnM4MultimodalStudio.recordOralTeachBackFeedback, {
      learningVoidId: seeded.learningVoidId,
      blueprintRevisionId: rev2Id,
      payloadJson: JSON.stringify({
        ...buildOralFeedbackPayload({ feedbackId: 'speak-fb-shared', promptId: 'speak-prompt-r2', sourceUrl: SOURCE_B }),
        transcriptExcerpt: 'Revision two updated oral explanation.',
      }),
    })).toMatchObject({ ok: true, revision: 2 })

    // R2 sees the updated feedback cleanly
    const stateR2 = await asA.query(api.learnM4MultimodalStudio.getMultimodalStudioState, {
      learningVoidId: seeded.learningVoidId,
      blueprintRevisionId: rev2Id,
    })
    expect(stateR2!.oralTeachBackFeedback).toMatchObject({
      feedbackId: 'speak-fb-shared',
      promptId: 'speak-prompt-r2',
      availability: 'available',
      transcriptExcerpt: 'Revision two updated oral explanation.',
    })

    // R1 no longer sees or leaks R2's updated feedback
    const stateR1 = await asA.query(api.learnM4MultimodalStudio.getMultimodalStudioState, {
      learningVoidId: seeded.learningVoidId,
      blueprintRevisionId: seeded.blueprintRevisionId,
    })
    expect(stateR1!.oralTeachBackFeedback).toBeNull()
    expect(stateR1!.oralTeachBackFeedbackHistory).toEqual([])
  })

  test('rejects withdrawn, suppressed, or evidence-unavailable maintenance drill candidates before persistence (Astra P1 #1)', async () => {
    m4Flags.enabled = true
    const t = convexTest(schema, modules)
    const seeded = await seedStudioOwner(t, USER_A, { planTier: 'studio' })
    const asA = t.withIdentity(USER_A)

    const rejectedCases: ReadonlyArray<{ label: string, cardId: string, patch: Record<string, unknown> }> = [
      { label: 'isWithdrawn=true', cardId: 'card-reject-withdrawn', patch: { isWithdrawn: true } },
      { label: 'isSuppressed=true', cardId: 'card-reject-suppressed', patch: { isSuppressed: true } },
      { label: 'evidenceAvailability=source_withdrawn_suppressed', cardId: 'card-reject-ev-withdrawn', patch: { evidenceAvailability: 'source_withdrawn_suppressed' } },
      { label: 'evidenceAvailability=evidence_unavailable', cardId: 'card-reject-ev-unavailable', patch: { evidenceAvailability: 'evidence_unavailable' } },
      { label: 'evidenceAvailability=unavailable', cardId: 'card-reject-ev-raw-unavailable', patch: { evidenceAvailability: 'unavailable' } },
    ]

    for (const c of rejectedCases) {
      await expect(asA.mutation(api.learnM4MultimodalStudio.upsertMultimodalArtifact, {
        learningVoidId: seeded.learningVoidId,
        objectiveId: seeded.objIndependent,
        artifactKind: 'maintenance_drill_card',
        payloadJson: JSON.stringify({
          ...buildDrillCardPayload({ cardId: c.cardId, sourceUrl: SOURCE_B }),
          ...c.patch,
        }),
      })).rejects.toThrow(/cannot persist withdrawn, suppressed, or evidence-unavailable|Invalid maintenance_drill candidate/i)

      expect(await asA.mutation(api.learnM4MultimodalStudio.recordMaintenanceDrillRating, {
        learningVoidId: seeded.learningVoidId,
        blueprintRevisionId: seeded.blueprintRevisionId,
        objectiveId: seeded.objIndependent,
        cardId: c.cardId,
        quality: 4,
      })).toMatchObject({ ok: false, enabled: true, reason: 'drill_card_not_found' })
    }

    const persistedCount = await t.run(async ctx =>
      (await ctx.db.query('learnM4MaintenanceDrillStates').take(10)).length,
    )
    expect(persistedCount).toBe(0)

    const state = await asA.query(api.learnM4MultimodalStudio.getMultimodalStudioState, {
      learningVoidId: seeded.learningVoidId,
    })
    expect(state!.maintenanceDrillQueue.selectedCards).toEqual([])
    expect(state!.maintenanceDrillItems).toEqual([])
  })

  test('pins canonical path & representation authority revisions so withdraw -> reinstate NEVER revives stale artifacts until freshly re-persisted (Astra P1 #2)', async () => {
    m4Flags.enabled = true
    const t = convexTest(schema, modules)
    const seeded = await seedStudioOwner(t, USER_A, { planTier: 'studio' })
    const asA = t.withIdentity(USER_A)

    // 1. Admit SOURCE_A at initial canonical revision 0 via real registered storeVerifiedSharedPublicSource
    phaseGFlags.enabled = true
    const initialGrant = await t.mutation(internal.learnPhaseGSearch.storeVerifiedSharedPublicSource, {
      canonicalUrl: SOURCE_A,
      publicLocator: SOURCE_A,
      title: 'Introductory Statistics 2e',
      attribution: 'OpenStax',
      license: 'CC-BY-4.0',
      licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
      rightsProvenance: 'html_license',
      contentHash: 'm4-regrant-hash-001',
      contentType: 'text/html',
      verifiedExcerpt: 'Bayes rule connects prior odds and likelihood ratio cleanly.',
      expectedRightsRevision: 0,
    })
    expect(initialGrant).toMatchObject({ rightsRevision: 0 })
    phaseGFlags.enabled = false

    // 2. Persist ALL 5 multimodal artifact families under SOURCE_A (rev 0) + 1 legacy row without sourceAuthorityPins
    expect(await asA.mutation(api.learnM4MultimodalStudio.upsertMultimodalArtifact, {
      learningVoidId: seeded.learningVoidId,
      artifactKind: 'audio_milestone_lecture',
      payloadJson: JSON.stringify(buildAudioLecturePayload({ lectureId: 'lec-regrant-1', sourceUrl: SOURCE_A })),
    })).toMatchObject({ ok: true })
    expect(await asA.mutation(api.learnM4MultimodalStudio.upsertMultimodalArtifact, {
      learningVoidId: seeded.learningVoidId,
      artifactKind: 'active_viewing_video',
      payloadJson: JSON.stringify(buildActiveViewingPayload({ lessonId: 'vid-regrant-1', sourceUrl: SOURCE_A })),
    })).toMatchObject({ ok: true })
    expect(await asA.mutation(api.learnM4MultimodalStudio.upsertMultimodalArtifact, {
      learningVoidId: seeded.learningVoidId,
      artifactKind: 'oral_teach_back_prompt',
      payloadJson: JSON.stringify(buildOralPromptPayload({ promptId: 'speak-regrant-1', sourceUrl: SOURCE_A })),
    })).toMatchObject({ ok: true })
    expect(await asA.mutation(api.learnM4MultimodalStudio.recordOralTeachBackFeedback, {
      learningVoidId: seeded.learningVoidId,
      payloadJson: JSON.stringify({
        ...buildOralFeedbackPayload({ feedbackId: 'speak-fb-regrant-1', promptId: 'speak-regrant-1', sourceUrl: SOURCE_A }),
        provenanceTier: 'T2' as const,
        rightsDependent: false,
        sourceDependencies: [],
      }),
    })).toMatchObject({ ok: true })
    expect(await asA.mutation(api.learnM4MultimodalStudio.upsertMultimodalArtifact, {
      learningVoidId: seeded.learningVoidId,
      objectiveId: seeded.objIndependent,
      artifactKind: 'maintenance_drill_card',
      payloadJson: JSON.stringify(buildDrillCardPayload({ cardId: 'card-regrant-1', sourceUrl: SOURCE_A })),
    })).toMatchObject({ ok: true })
    expect(await asA.mutation(api.learnM4MultimodalStudio.upsertConceptLabCacheEntry, {
      learningVoidId: seeded.learningVoidId,
      payloadJson: JSON.stringify(buildConceptLabCachePayload({ conceptSlug: 'cs-graph-bfs-regrant', sourceUrl: SOURCE_A })),
    })).toMatchObject({ ok: true })

    // Insert legacy artifact row lacking sourceAuthorityPins to prove legacy fail-closed handling
    await t.run(async (ctx) => {
      await ctx.db.insert('learnM4MultimodalArtifacts', {
        userId: USER_A.tokenIdentifier,
        learningVoidId: seeded.learningVoidId,
        blueprintRevisionId: seeded.blueprintRevisionId,
        storageVersion: 'learn-v2.m4-multimodal-storage.v1',
        contractVersion: LEARN_M4_MULTIMODAL_CONTRACT_VERSION,
        artifactKind: 'audio_milestone_lecture',
        artifactKey: 'lec-legacy-nopins',
        conceptIds: ['base-rate-dominance'],
        provenanceTier: 'T0',
        rightsDependent: true,
        sourceCanonicalUrls: [SOURCE_A],
        targetDurationMinutes: 8,
        quotaPeriodKey: '2026-12',
        payloadJson: JSON.stringify(buildAudioLecturePayload({ lectureId: 'lec-legacy-nopins', sourceUrl: SOURCE_A })),
        awardsMastery: false,
        revision: 1,
        createdAt: BASE_TIME - 1_000,
        updatedAt: BASE_TIME - 1_000,
      })
    })

    // Confirm persisted pins captured exact rev 0 for SOURCE_A across all 3 tables
    const storedRev0 = await t.run(async ctx => ({
      artifacts: await ctx.db.query('learnM4MultimodalArtifacts').collect(),
      drills: await ctx.db.query('learnM4MaintenanceDrillStates').collect(),
      caches: await ctx.db.query('learnM4ConceptLabCache').collect(),
    }))
    const pinnedLecture = storedRev0.artifacts.find(a => a.artifactKey === 'lec-regrant-1')
    expect(pinnedLecture?.sourceAuthorityPins).toEqual(expect.arrayContaining([
      { canonicalUrl: SOURCE_A, pathRightsRevision: 0, representationRightsRevision: 0 },
    ]))
    expect(storedRev0.drills[0]?.sourceAuthorityPins).toEqual([
      { canonicalUrl: SOURCE_A, pathRightsRevision: 0, representationRightsRevision: 0 },
    ])
    expect(storedRev0.caches[0]?.sourceAuthorityPins).toEqual([
      { canonicalUrl: SOURCE_A, pathRightsRevision: 0, representationRightsRevision: 0 },
    ])

    // 3. Withdraw SOURCE_A canonically, then reinstate permission at newer revision 1!
    await t.run(async (ctx) => {
      await withdrawObservedPublicAccess(ctx, { urls: [SOURCE_A], reason: 'noarchive', now: BASE_TIME + 5_000 })
    })
    phaseGFlags.enabled = true
    const regrant = await t.mutation(internal.learnPhaseGSearch.storeVerifiedSharedPublicSource, {
      canonicalUrl: SOURCE_A,
      publicLocator: SOURCE_A,
      title: 'Introductory Statistics 2e',
      attribution: 'OpenStax',
      license: 'CC-BY-4.0',
      licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
      rightsProvenance: 'html_license',
      contentHash: 'm4-regrant-hash-001',
      contentType: 'text/html',
      verifiedExcerpt: 'Bayes rule connects prior odds and likelihood ratio cleanly.',
      expectedRightsRevision: 1,
    })
    expect(regrant).toMatchObject({ rightsRevision: 1 })
    phaseGFlags.enabled = false

    const liveAuthAfterRegrant = await t.run(async (ctx) => {
      const pathAuth = await readAuthority(ctx, SOURCE_A)
      const reprAuth = await readRepresentationAuthority(ctx, SOURCE_A, pathAuth?.cache ?? null)
      return { pathDenied: pathAuth?.denied, pathRev: pathAuth?.revision, reprDenied: reprAuth?.denied, reprRev: reprAuth?.revision }
    })
    expect(liveAuthAfterRegrant).toEqual({ pathDenied: false, pathRev: 1, reprDenied: false, reprRev: 1 })

    // 4. Stale artifacts (pinned at rev 0 AND legacy row without pins) MUST ALL stay suppressed despite reinstated permission!
    const stateAfterRegrant = await asA.query(api.learnM4MultimodalStudio.getMultimodalStudioState, {
      learningVoidId: seeded.learningVoidId,
    })
    expect(stateAfterRegrant!.withdrawnSourceDetected).toBe(true)
    expect(stateAfterRegrant!.audioLectures).toHaveLength(2)
    for (const lec of stateAfterRegrant!.audioLectures) {
      expect(lec).toMatchObject({ availability: 'source_withdrawn_suppressed', audioUrl: null, transcriptSegments: [] })
    }
    expect(stateAfterRegrant!.activeViewingLesson).toMatchObject({ availability: 'source_withdrawn_suppressed', videoUrl: null })
    expect(stateAfterRegrant!.oralTeachBackPrompt).toMatchObject({ availability: 'source_withdrawn_suppressed', prompt: null })
    expect(stateAfterRegrant!.oralTeachBackFeedback).toMatchObject({
      feedbackId: 'speak-fb-regrant-1',
      availability: 'source_withdrawn_suppressed',
      transcriptExcerpt: null,
    })
    expect(stateAfterRegrant!.maintenanceDrillQueue.selectedCards).toEqual([])
    expect(stateAfterRegrant!.maintenanceDrillQueue.excludedReasons).toEqual(expect.arrayContaining([
      { cardId: 'card-regrant-1', conceptId: 'base-rate-dominance', reason: 'source_withdrawn_suppressed' },
    ]))
    expect(stateAfterRegrant!.conceptLabCacheEntries[0]).toMatchObject({
      availability: 'source_withdrawn_suppressed',
      cacheHitValid: false,
      invalidatedByRightsWithdrawal: true,
      template: null,
    })

    // Rating stale drill card & attaching feedback to stale prompt MUST both fail closed!
    expect(await asA.mutation(api.learnM4MultimodalStudio.recordMaintenanceDrillRating, {
      learningVoidId: seeded.learningVoidId,
      blueprintRevisionId: seeded.blueprintRevisionId,
      objectiveId: seeded.objIndependent,
      cardId: 'card-regrant-1',
      quality: 4,
    })).toMatchObject({ ok: false, enabled: true, reason: 'source_withdrawn_suppressed' })

    expect(await asA.mutation(api.learnM4MultimodalStudio.recordOralTeachBackFeedback, {
      learningVoidId: seeded.learningVoidId,
      payloadJson: JSON.stringify(buildOralFeedbackPayload({ feedbackId: 'speak-fb-on-stale-prompt', promptId: 'speak-regrant-1', sourceUrl: SOURCE_A })),
    })).toMatchObject({ ok: false, enabled: true, reason: 'source_withdrawn_suppressed' })

    // Owner dataExport.getUserDataPage MUST keep ALL stale rows suppressed across all 3 M4 collections (even off-mode!)
    m4Flags.enabled = false
    const authId1 = await authorizeExport(asA)
    for (const collection of ['learnM4MultimodalArtifacts', 'learnM4MaintenanceDrillStates', 'learnM4ConceptLabCache'] as const) {
      const exported = await asA.query(api.dataExport.getUserDataPage, {
        collection,
        authorizationId: authId1,
        paginationOpts: { cursor: null, numItems: 8 },
      })
      expect(exported.page.length).toBeGreaterThan(0)
      for (const row of exported.page as Array<Record<string, unknown>>) {
        expect(row.availability).toBe('source_withdrawn_suppressed')
      }
    }

    // 5. Freshly re-validate & re-persist under new rev 1 authority -> re-persisted artifacts recover while un-refreshed legacy row stays suppressed!
    m4Flags.enabled = true
    vi.setSystemTime(BASE_TIME + 20_000)
    expect(await asA.mutation(api.learnM4MultimodalStudio.upsertMultimodalArtifact, {
      learningVoidId: seeded.learningVoidId,
      artifactKind: 'audio_milestone_lecture',
      payloadJson: JSON.stringify(buildAudioLecturePayload({ lectureId: 'lec-regrant-1', sourceUrl: SOURCE_A })),
    })).toMatchObject({ ok: true, revision: 2 })
    expect(await asA.mutation(api.learnM4MultimodalStudio.upsertMultimodalArtifact, {
      learningVoidId: seeded.learningVoidId,
      artifactKind: 'active_viewing_video',
      payloadJson: JSON.stringify(buildActiveViewingPayload({ lessonId: 'vid-regrant-1', sourceUrl: SOURCE_A })),
    })).toMatchObject({ ok: true, revision: 2 })
    expect(await asA.mutation(api.learnM4MultimodalStudio.upsertMultimodalArtifact, {
      learningVoidId: seeded.learningVoidId,
      artifactKind: 'oral_teach_back_prompt',
      payloadJson: JSON.stringify(buildOralPromptPayload({ promptId: 'speak-regrant-1', sourceUrl: SOURCE_A })),
    })).toMatchObject({ ok: true, revision: 2 })
    expect(await asA.mutation(api.learnM4MultimodalStudio.recordOralTeachBackFeedback, {
      learningVoidId: seeded.learningVoidId,
      payloadJson: JSON.stringify({
        ...buildOralFeedbackPayload({ feedbackId: 'speak-fb-regrant-1', promptId: 'speak-regrant-1', sourceUrl: SOURCE_A }),
        provenanceTier: 'T2' as const,
        rightsDependent: false,
        sourceDependencies: [],
      }),
    })).toMatchObject({ ok: true, revision: 2 })
    expect(await asA.mutation(api.learnM4MultimodalStudio.upsertMultimodalArtifact, {
      learningVoidId: seeded.learningVoidId,
      objectiveId: seeded.objIndependent,
      artifactKind: 'maintenance_drill_card',
      payloadJson: JSON.stringify(buildDrillCardPayload({ cardId: 'card-regrant-1', sourceUrl: SOURCE_A })),
    })).toMatchObject({ ok: true, revision: 2 })
    expect(await asA.mutation(api.learnM4MultimodalStudio.upsertConceptLabCacheEntry, {
      learningVoidId: seeded.learningVoidId,
      payloadJson: JSON.stringify(buildConceptLabCachePayload({ conceptSlug: 'cs-graph-bfs-regrant', sourceUrl: SOURCE_A })),
    })).toMatchObject({ ok: true, revision: 2 })

    const stateAfterRefresh = await asA.query(api.learnM4MultimodalStudio.getMultimodalStudioState, {
      learningVoidId: seeded.learningVoidId,
    })
    expect(stateAfterRefresh!.audioLecture).toMatchObject({ lectureId: 'lec-regrant-1', availability: 'available' })
    expect(stateAfterRefresh!.audioLectures.find(l => l.lectureId === 'lec-legacy-nopins')).toMatchObject({
      availability: 'source_withdrawn_suppressed',
    })
    expect(stateAfterRefresh!.activeViewingLesson).toMatchObject({ lessonId: 'vid-regrant-1', availability: 'available' })
    expect(stateAfterRefresh!.oralTeachBackPrompt).toMatchObject({ promptId: 'speak-regrant-1', availability: 'available' })
    expect(stateAfterRefresh!.oralTeachBackFeedback).toMatchObject({ feedbackId: 'speak-fb-regrant-1', availability: 'available' })
    expect(stateAfterRefresh!.maintenanceDrillQueue.selectedCards.map(c => c.cardId)).toEqual(['card-regrant-1'])
    expect(stateAfterRefresh!.conceptLabCacheEntries[0]).toMatchObject({ availability: 'available', cacheHitValid: true })

    expect(await asA.mutation(api.learnM4MultimodalStudio.recordMaintenanceDrillRating, {
      learningVoidId: seeded.learningVoidId,
      blueprintRevisionId: seeded.blueprintRevisionId,
      objectiveId: seeded.objIndependent,
      cardId: 'card-regrant-1',
      quality: 4,
    })).toMatchObject({ ok: true, cardId: 'card-regrant-1' })

    const authId2 = await authorizeExport(asA)
    const exportedArtifacts = await asA.query(api.dataExport.getUserDataPage, {
      collection: 'learnM4MultimodalArtifacts',
      authorizationId: authId2,
      paginationOpts: { cursor: null, numItems: 8 },
    })
    const exportedByKey = new Map((exportedArtifacts.page as Array<Record<string, unknown>>).map(r => [String(r.artifactKey), r.availability]))
    expect(exportedByKey.get('lec-regrant-1')).toBe('available')
    expect(exportedByKey.get('vid-regrant-1')).toBe('available')
    expect(exportedByKey.get('speak-regrant-1')).toBe('available')
    expect(exportedByKey.get('speak-fb-regrant-1')).toBe('available')
    expect(exportedByKey.get('lec-legacy-nopins')).toBe('source_withdrawn_suppressed')
  })

  test('permits Phase E re-earned mastery with historical revokedAtUtcMs across upsert, query, and rating consistently (Astra P2 #3)', async () => {
    m4Flags.enabled = true
    const t = convexTest(schema, modules)
    const seeded = await seedStudioOwner(t, USER_A, { planTier: 'studio' })
    const asA = t.withIdentity(USER_A)

    // Simulate Phase E revocation followed by fresh qualifying passes restoring independent & retained with liveReadiness=true
    // (revokedAtUtcMs remains set historically, matching shared/learn-v2-mastery-ladder.test.ts:692-744).
    await t.run(async (ctx) => {
      const m = await seedMeasurementStorage(ctx, USER_A.tokenIdentifier)
      const responseTemplate = (await ctx.db.get(m.rows.learnResponses))!
      const { _id: _respId, _creationTime: _respCreated, ...respRest } = responseTemplate
      if (!('contextPins' in respRest) || respRest.contextPins.kind !== 'session') {
        throw new Error('Expected session-scoped response fixture')
      }
      const mkPass = async (objectiveId: Id<'learnObjectives'>, key: string, stateAfter: 'independent' | 'retained') => {
        const submissionId = await ctx.db.insert('learnResponses', {
          ...respRest,
          learningVoidId: seeded.learningVoidId,
          blueprintRevisionId: seeded.blueprintRevisionId,
          objectiveId,
        })
        const attemptId = await ctx.db.insert('masteryAttempts', {
          userId: USER_A.tokenIdentifier,
          blueprintRevisionId: seeded.blueprintRevisionId,
          objectiveId,
          submissionId,
          kind: stateAfter === 'retained' ? 'retained_transfer' : 'independent_application',
          attemptedAt: BASE_TIME - 5_000,
          idempotencyKey: key,
          serverScorePercent: 95,
          response: 'Fresh qualifying post-revocation explanation.',
          usedHint: false,
          usedReveal: false,
          allEssentialCriteriaMet: true,
          masteryStateBefore: 'guided',
          masteryStateAfter: stateAfter,
        })
        return {
          attemptId,
          submissionId,
          caseId: m.rows.learnAssessmentCases,
          acceptedAtUtcMs: BASE_TIME - 5_000,
          scoreCommittedAtUtcMs: BASE_TIME - 4_000,
          sequence: 9,
        }
      }

      const indPass = await mkPass(seeded.objIndependent, 'att-reearned-ind', 'independent')
      const retPass = await mkPass(seeded.objRetained, 'att-reearned-ret', 'retained')

      await ctx.db.patch(seeded.ladderIndependentId, {
        rung: 'independent',
        liveReadiness: true,
        evidenceAvailability: 'available',
        proofSequenceEpoch: 2,
        revokedAtUtcMs: BASE_TIME - 500_000,
        independentBasis: [indPass],
      })
      await ctx.db.patch(seeded.ladderRetainedId, {
        rung: 'retained',
        liveReadiness: true,
        evidenceAvailability: 'available',
        proofSequenceEpoch: 2,
        revokedAtUtcMs: BASE_TIME - 500_000,
        independentBasis: [indPass],
        retainedBasis: [retPass],
      })
    })

    // Both re-earned objectives MUST pass upsert -> query -> rating cleanly
    expect(await asA.mutation(api.learnM4MultimodalStudio.upsertMultimodalArtifact, {
      learningVoidId: seeded.learningVoidId,
      objectiveId: seeded.objIndependent,
      artifactKind: 'maintenance_drill_card',
      payloadJson: JSON.stringify(buildDrillCardPayload({ cardId: 'card-reearned-ind', masteryRung: 'independent', sourceUrl: SOURCE_B })),
    })).toMatchObject({ ok: true, artifactKey: 'card-reearned-ind' })

    expect(await asA.mutation(api.learnM4MultimodalStudio.upsertMultimodalArtifact, {
      learningVoidId: seeded.learningVoidId,
      objectiveId: seeded.objRetained,
      artifactKind: 'maintenance_drill_card',
      payloadJson: JSON.stringify(buildDrillCardPayload({ cardId: 'card-reearned-ret', conceptId: 'cond-indep', masteryRung: 'retained', sourceUrl: SOURCE_B })),
    })).toMatchObject({ ok: true, artifactKey: 'card-reearned-ret' })

    // Currently-revoked (needs_review / liveReadiness=false) objective MUST remain blocked
    expect(await asA.mutation(api.learnM4MultimodalStudio.upsertMultimodalArtifact, {
      learningVoidId: seeded.learningVoidId,
      objectiveId: seeded.objNeedsReview,
      artifactKind: 'maintenance_drill_card',
      payloadJson: JSON.stringify(buildDrillCardPayload({ cardId: 'card-still-revoked', masteryRung: 'independent', sourceUrl: SOURCE_B })),
    })).toMatchObject({ ok: false, reason: 'ineligible_mastery_rung', masteryRung: 'needs_review' })

    const state = await asA.query(api.learnM4MultimodalStudio.getMultimodalStudioState, {
      learningVoidId: seeded.learningVoidId,
    })
    expect(state!.maintenanceDrillQueue.selectedCards.map(c => c.cardId).sort()).toEqual(['card-reearned-ind', 'card-reearned-ret'])

    expect(await asA.mutation(api.learnM4MultimodalStudio.recordMaintenanceDrillRating, {
      learningVoidId: seeded.learningVoidId,
      blueprintRevisionId: seeded.blueprintRevisionId,
      objectiveId: seeded.objIndependent,
      cardId: 'card-reearned-ind',
      quality: 4,
    })).toMatchObject({ ok: true, cardId: 'card-reearned-ind' })

    expect(await asA.mutation(api.learnM4MultimodalStudio.recordMaintenanceDrillRating, {
      learningVoidId: seeded.learningVoidId,
      blueprintRevisionId: seeded.blueprintRevisionId,
      objectiveId: seeded.objRetained,
      cardId: 'card-reearned-ret',
      quality: 5,
    })).toMatchObject({ ok: true, cardId: 'card-reearned-ret' })
  })

  test('matches primary oralTeachBackFeedback to primary promptId and conceptId while preserving feedback history (Astra P2 #4)', async () => {
    m4Flags.enabled = true
    const t = convexTest(schema, modules)
    const seeded = await seedStudioOwner(t, USER_A, { planTier: 'studio' })
    const asA = t.withIdentity(USER_A)

    // 1. Create Prompt A and record Feedback A
    expect(await asA.mutation(api.learnM4MultimodalStudio.upsertMultimodalArtifact, {
      learningVoidId: seeded.learningVoidId,
      artifactKind: 'oral_teach_back_prompt',
      payloadJson: JSON.stringify(buildOralPromptPayload({ promptId: 'speak-prompt-a', conceptId: 'base-rate-dominance', sourceUrl: SOURCE_B })),
    })).toMatchObject({ ok: true })

    vi.setSystemTime(BASE_TIME + 1_000)
    expect(await asA.mutation(api.learnM4MultimodalStudio.recordOralTeachBackFeedback, {
      learningVoidId: seeded.learningVoidId,
      payloadJson: JSON.stringify(buildOralFeedbackPayload({ feedbackId: 'speak-fb-a', promptId: 'speak-prompt-a', conceptId: 'base-rate-dominance', sourceUrl: SOURCE_B })),
    })).toMatchObject({ ok: true })

    const stateAfterA = await asA.query(api.learnM4MultimodalStudio.getMultimodalStudioState, {
      learningVoidId: seeded.learningVoidId,
    })
    expect(stateAfterA!.oralTeachBackPrompt?.promptId).toBe('speak-prompt-a')
    expect(stateAfterA!.oralTeachBackFeedback?.feedbackId).toBe('speak-fb-a')
    expect(stateAfterA!.oralTeachBackFeedbackHistory.map(f => f.feedbackId)).toEqual(['speak-fb-a'])

    // 2. Create newer Prompt B -> primary oralTeachBackFeedback MUST be null (NEVER Feedback A!), while history preserves Feedback A
    vi.setSystemTime(BASE_TIME + 5_000)
    expect(await asA.mutation(api.learnM4MultimodalStudio.upsertMultimodalArtifact, {
      learningVoidId: seeded.learningVoidId,
      artifactKind: 'oral_teach_back_prompt',
      payloadJson: JSON.stringify(buildOralPromptPayload({ promptId: 'speak-prompt-b', conceptId: 'likelihood-ratio', sourceUrl: SOURCE_B })),
    })).toMatchObject({ ok: true })

    const stateAfterPromptB = await asA.query(api.learnM4MultimodalStudio.getMultimodalStudioState, {
      learningVoidId: seeded.learningVoidId,
    })
    expect(stateAfterPromptB!.oralTeachBackPrompt?.promptId).toBe('speak-prompt-b')
    expect(stateAfterPromptB!.oralTeachBackPrompt?.conceptId).toBe('likelihood-ratio')
    expect(stateAfterPromptB!.oralTeachBackFeedback).toBeNull()
    expect(stateAfterPromptB!.oralTeachBackFeedbackHistory.map(f => f.feedbackId)).toEqual(['speak-fb-a'])

    // 3. Record Feedback B for Prompt B -> primary oralTeachBackFeedback becomes Feedback B and history keeps both
    vi.setSystemTime(BASE_TIME + 10_000)
    expect(await asA.mutation(api.learnM4MultimodalStudio.recordOralTeachBackFeedback, {
      learningVoidId: seeded.learningVoidId,
      payloadJson: JSON.stringify(buildOralFeedbackPayload({ feedbackId: 'speak-fb-b', promptId: 'speak-prompt-b', conceptId: 'likelihood-ratio', sourceUrl: SOURCE_B })),
    })).toMatchObject({ ok: true })

    const stateAfterFeedbackB = await asA.query(api.learnM4MultimodalStudio.getMultimodalStudioState, {
      learningVoidId: seeded.learningVoidId,
    })
    expect(stateAfterFeedbackB!.oralTeachBackPrompt?.promptId).toBe('speak-prompt-b')
    expect(stateAfterFeedbackB!.oralTeachBackFeedback?.feedbackId).toBe('speak-fb-b')
    expect(stateAfterFeedbackB!.oralTeachBackFeedback?.promptId).toBe('speak-prompt-b')
    expect(stateAfterFeedbackB!.oralTeachBackFeedback?.conceptId).toBe('likelihood-ratio')
    expect(stateAfterFeedbackB!.oralTeachBackFeedbackHistory.map(f => f.feedbackId)).toEqual(['speak-fb-b', 'speak-fb-a'])
  })

  test('Fix Cycle 2 P1 #2: fails closed at initial revision 0 when sourceAuthorityPins are absent, incomplete, or null across query, rating, and off-mode export', async () => {
    const t = convexTest(schema, modules)
    const seeded = await seedStudioOwner(t, USER_A, { planTier: 'studio' })
    const asA = t.withIdentity(USER_A)

    // Confirm live canonical authority for SOURCE_A is at initial revision 0 with zero prior revocations
    const initialAuth = await t.run(async (ctx) => {
      const pathAuth = await readAuthority(ctx, SOURCE_A)
      const reprAuth = await readRepresentationAuthority(ctx, SOURCE_A, pathAuth?.cache ?? null)
      return {
        pathDenied: pathAuth?.denied,
        pathRev: pathAuth?.revision,
        reprDenied: reprAuth?.denied,
        reprRev: reprAuth?.revision,
        pathWithdrawnAt: pathAuth?.root?.rightsWithdrawnAt,
        reprWithdrawnAt: reprAuth?.root?.rightsWithdrawnAt,
      }
    })
    expect(initialAuth).toEqual({
      pathDenied: false,
      pathRev: 0,
      reprDenied: false,
      reprRev: 0,
      pathWithdrawnAt: undefined,
      reprWithdrawnAt: undefined,
    })

    // Seed legacy/malformed source-backed rows at rev 0 across all 3 M4 tables:
    // - absent pins (undefined)
    // - incomplete pins (empty array)
    // - null pathRightsRevision / null representationRightsRevision
    // Plus one non-source-backed T2 row (sourceCanonicalUrls: []) to verify it stays available.
    await t.run(async (ctx) => {
      const owner = await ctx.db
        .query('users')
        .withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', USER_A.tokenIdentifier))
        .first()
      if (owner) await ctx.db.patch(owner._id, { hasLearnM4MultimodalRecords: true })

      await ctx.db.insert('learnM4MultimodalArtifacts', {
        userId: USER_A.tokenIdentifier,
        learningVoidId: seeded.learningVoidId,
        blueprintRevisionId: seeded.blueprintRevisionId,
        storageVersion: 'learn-v2.m4-multimodal-storage.v1',
        contractVersion: LEARN_M4_MULTIMODAL_CONTRACT_VERSION,
        artifactKind: 'audio_milestone_lecture',
        artifactKey: 'lec-rev0-missing-pins',
        conceptIds: ['base-rate-dominance'],
        provenanceTier: 'T0',
        rightsDependent: true,
        sourceCanonicalUrls: [SOURCE_A],
        payloadJson: JSON.stringify(buildAudioLecturePayload({ lectureId: 'lec-rev0-missing-pins', sourceUrl: SOURCE_A })),
        awardsMastery: false,
        revision: 1,
        createdAt: BASE_TIME,
        updatedAt: BASE_TIME,
      })

      await ctx.db.insert('learnM4MultimodalArtifacts', {
        userId: USER_A.tokenIdentifier,
        learningVoidId: seeded.learningVoidId,
        blueprintRevisionId: seeded.blueprintRevisionId,
        storageVersion: 'learn-v2.m4-multimodal-storage.v1',
        contractVersion: LEARN_M4_MULTIMODAL_CONTRACT_VERSION,
        artifactKind: 'audio_milestone_lecture',
        artifactKey: 'lec-rev0-null-path-pin',
        conceptIds: ['base-rate-dominance'],
        provenanceTier: 'T0',
        rightsDependent: true,
        sourceCanonicalUrls: [SOURCE_A],
        sourceAuthorityPins: [{ canonicalUrl: SOURCE_A, pathRightsRevision: null, representationRightsRevision: 0 }],
        payloadJson: JSON.stringify(buildAudioLecturePayload({ lectureId: 'lec-rev0-null-path-pin', sourceUrl: SOURCE_A })),
        awardsMastery: false,
        revision: 1,
        createdAt: BASE_TIME + 100,
        updatedAt: BASE_TIME + 100,
      })

      await ctx.db.insert('learnM4MultimodalArtifacts', {
        userId: USER_A.tokenIdentifier,
        learningVoidId: seeded.learningVoidId,
        blueprintRevisionId: seeded.blueprintRevisionId,
        storageVersion: 'learn-v2.m4-multimodal-storage.v1',
        contractVersion: LEARN_M4_MULTIMODAL_CONTRACT_VERSION,
        artifactKind: 'active_viewing_video',
        artifactKey: 'vid-rev0-incomplete-pins',
        conceptIds: ['base-rate-dominance'],
        provenanceTier: 'T0',
        rightsDependent: true,
        sourceCanonicalUrls: [SOURCE_A],
        sourceAuthorityPins: [],
        payloadJson: JSON.stringify(buildActiveViewingPayload({ lessonId: 'vid-rev0-incomplete-pins', sourceUrl: SOURCE_A })),
        awardsMastery: false,
        revision: 1,
        createdAt: BASE_TIME + 200,
        updatedAt: BASE_TIME + 200,
      })

      await ctx.db.insert('learnM4MultimodalArtifacts', {
        userId: USER_A.tokenIdentifier,
        learningVoidId: seeded.learningVoidId,
        blueprintRevisionId: seeded.blueprintRevisionId,
        storageVersion: 'learn-v2.m4-multimodal-storage.v1',
        contractVersion: LEARN_M4_MULTIMODAL_CONTRACT_VERSION,
        artifactKind: 'oral_teach_back_prompt',
        artifactKey: 'speak-rev0-t2-unpinned',
        conceptIds: ['base-rate-dominance'],
        provenanceTier: 'T2',
        rightsDependent: false,
        sourceCanonicalUrls: [],
        payloadJson: JSON.stringify({
          ...buildOralPromptPayload({ promptId: 'speak-rev0-t2-unpinned', sourceUrl: SOURCE_A }),
          provenanceTier: 'T2' as const,
          rightsDependent: false,
          sourceDependencies: [],
        }),
        awardsMastery: false,
        revision: 1,
        createdAt: BASE_TIME + 250,
        updatedAt: BASE_TIME + 250,
      })

      const drillBase = buildDrillCardPayload({ cardId: 'card-rev0-missing-pins', sourceUrl: SOURCE_A })
      await ctx.db.insert('learnM4MaintenanceDrillStates', {
        userId: USER_A.tokenIdentifier,
        learningVoidId: seeded.learningVoidId,
        blueprintRevisionId: seeded.blueprintRevisionId,
        objectiveId: seeded.objIndependent,
        storageVersion: 'learn-v2.m4-multimodal-storage.v1',
        contractVersion: LEARN_M4_MULTIMODAL_CONTRACT_VERSION,
        cardId: 'card-rev0-missing-pins',
        conceptId: drillBase.conceptId,
        conceptLabel: 'Base-rate dominance',
        prompt: drillBase.prompt,
        explanation: 'Compare prior odds against the likelihood ratio.',
        estimatedSeconds: drillBase.estimatedSeconds,
        dueAtMs: drillBase.dueAtMs,
        stabilityDays: drillBase.stabilityDays,
        easeFactor: drillBase.easeFactor,
        repetitions: drillBase.repetitions,
        intervalDays: drillBase.intervalDays,
        provenanceTier: 'T0',
        rightsDependent: true,
        sourceDependenciesJson: JSON.stringify(drillBase.sourceDependencies),
        sourceCanonicalUrls: [SOURCE_A],
        awardsMastery: false,
        revision: 1,
        createdAt: BASE_TIME + 300,
        updatedAt: BASE_TIME + 300,
      })

      await ctx.db.insert('learnM4MaintenanceDrillStates', {
        userId: USER_A.tokenIdentifier,
        learningVoidId: seeded.learningVoidId,
        blueprintRevisionId: seeded.blueprintRevisionId,
        objectiveId: seeded.objIndependent,
        storageVersion: 'learn-v2.m4-multimodal-storage.v1',
        contractVersion: LEARN_M4_MULTIMODAL_CONTRACT_VERSION,
        cardId: 'card-rev0-null-repr-pin',
        conceptId: drillBase.conceptId,
        conceptLabel: 'Base-rate dominance',
        prompt: drillBase.prompt,
        explanation: 'Compare prior odds against the likelihood ratio.',
        estimatedSeconds: drillBase.estimatedSeconds,
        dueAtMs: drillBase.dueAtMs,
        stabilityDays: drillBase.stabilityDays,
        easeFactor: drillBase.easeFactor,
        repetitions: drillBase.repetitions,
        intervalDays: drillBase.intervalDays,
        provenanceTier: 'T0',
        rightsDependent: true,
        sourceDependenciesJson: JSON.stringify(drillBase.sourceDependencies),
        sourceCanonicalUrls: [SOURCE_A],
        sourceAuthorityPins: [{ canonicalUrl: SOURCE_A, pathRightsRevision: 0, representationRightsRevision: null }],
        awardsMastery: false,
        revision: 1,
        createdAt: BASE_TIME + 350,
        updatedAt: BASE_TIME + 350,
      })

      const cachePayload = buildConceptLabCachePayload({ conceptSlug: 'cs-rev0-missing-pins', sourceUrl: SOURCE_A })
      await ctx.db.insert('learnM4ConceptLabCache', {
        userId: USER_A.tokenIdentifier,
        learningVoidId: seeded.learningVoidId,
        blueprintRevisionId: seeded.blueprintRevisionId,
        storageVersion: 'learn-v2.m4-multimodal-storage.v1',
        contractVersion: LEARN_M4_MULTIMODAL_CONTRACT_VERSION,
        cacheKey: 'concept-lab:cs-rev0-missing-pins:graph_bfs:1:digest-rev0:verified',
        conceptSlug: cachePayload.conceptSlug,
        engineKind: 'algorithm_stepper' as const,
        schemaVersion: cachePayload.schemaVersion,
        sourceDigest: cachePayload.sourceDigest,
        verifiedTrackSlug: cachePayload.verifiedTrackSlug,
        provenanceTier: 'T0',
        rightsDependent: true,
        sourceCanonicalUrls: [SOURCE_A],
        payloadJson: JSON.stringify(cachePayload),
        cachedAtMs: cachePayload.cachedAtMs,
        awardsMastery: false,
        revision: 1,
        createdAt: BASE_TIME + 400,
        updatedAt: BASE_TIME + 400,
      })
    })

    // 1. Studio query MUST suppress all source-backed rows with missing/incomplete/null pins at rev 0, while keeping T2 non-source row available
    m4Flags.enabled = true
    const state = await asA.query(api.learnM4MultimodalStudio.getMultimodalStudioState, {
      learningVoidId: seeded.learningVoidId,
    })
    expect(state!.withdrawnSourceDetected).toBe(true)
    expect(state!.audioLectures).toHaveLength(2)
    for (const lec of state!.audioLectures) {
      expect(lec).toMatchObject({ availability: 'source_withdrawn_suppressed', audioUrl: null, transcriptSegments: [] })
    }
    expect(state!.activeViewingLesson).toMatchObject({
      lessonId: 'vid-rev0-incomplete-pins',
      availability: 'source_withdrawn_suppressed',
      videoUrl: null,
    })
    expect(state!.oralTeachBackPrompt).toMatchObject({
      promptId: 'speak-rev0-t2-unpinned',
      availability: 'available',
    })
    expect(state!.maintenanceDrillQueue.selectedCards).toEqual([])
    expect(state!.maintenanceDrillQueue.excludedReasons).toEqual(expect.arrayContaining([
      { cardId: 'card-rev0-missing-pins', conceptId: 'base-rate-dominance', reason: 'source_withdrawn_suppressed' },
      { cardId: 'card-rev0-null-repr-pin', conceptId: 'base-rate-dominance', reason: 'source_withdrawn_suppressed' },
    ]))
    expect(state!.conceptLabCacheEntries[0]).toMatchObject({
      conceptSlug: 'cs-rev0-missing-pins',
      availability: 'source_withdrawn_suppressed',
      cacheHitValid: false,
      invalidatedByRightsWithdrawal: true,
      template: null,
    })

    // 2. Rating either unpinned or null-pinned drill card at rev 0 MUST fail closed
    for (const cardId of ['card-rev0-missing-pins', 'card-rev0-null-repr-pin']) {
      expect(await asA.mutation(api.learnM4MultimodalStudio.recordMaintenanceDrillRating, {
        learningVoidId: seeded.learningVoidId,
        blueprintRevisionId: seeded.blueprintRevisionId,
        objectiveId: seeded.objIndependent,
        cardId,
        quality: 4,
      })).toMatchObject({ ok: false, enabled: true, reason: 'source_withdrawn_suppressed' })
    }

    // 3. Off-mode personal dataExport MUST suppress all source-backed rows with missing/incomplete/null pins at rev 0 (and keep T2 non-source row available)
    m4Flags.enabled = false
    const authId = await authorizeExport(asA)
    const exportedArtifacts = await asA.query(api.dataExport.getUserDataPage, {
      collection: 'learnM4MultimodalArtifacts',
      authorizationId: authId,
      paginationOpts: { cursor: null, numItems: 10 },
    })
    const exportedArtifactRows = exportedArtifacts.page as Array<Record<string, unknown>>
    expect(exportedArtifactRows.find(r => r.artifactKey === 'lec-rev0-missing-pins')?.availability).toBe('source_withdrawn_suppressed')
    expect(exportedArtifactRows.find(r => r.artifactKey === 'lec-rev0-null-path-pin')?.availability).toBe('source_withdrawn_suppressed')
    expect(exportedArtifactRows.find(r => r.artifactKey === 'vid-rev0-incomplete-pins')?.availability).toBe('source_withdrawn_suppressed')
    expect(exportedArtifactRows.find(r => r.artifactKey === 'speak-rev0-t2-unpinned')?.availability).toBe('available')

    for (const collection of ['learnM4MaintenanceDrillStates', 'learnM4ConceptLabCache'] as const) {
      const exported = await asA.query(api.dataExport.getUserDataPage, {
        collection,
        authorizationId: authId,
        paginationOpts: { cursor: null, numItems: 10 },
      })
      expect(exported.page.length).toBeGreaterThan(0)
      for (const row of exported.page as Array<Record<string, unknown>>) {
        expect(row.availability).toBe('source_withdrawn_suppressed')
      }
    }
  })

  test('M4 Exit Finding #1 regression: preserves case-sensitive URL path and query across live reads, drill projection, and off-mode export', async () => {
    m4Flags.enabled = true
    const t = convexTest(schema, modules)
    const seeded = await seedStudioOwner(t, USER_A, { planTier: 'studio' })
    const asA = t.withIdentity(USER_A)

    const lowerPathUrl = 'https://oer.example.org/books/intro'
    const upperPathUrl = 'https://oer.example.org/books/Intro'
    const upperQueryUrl = 'https://oer.example.org/books/query?Ref=A'
    const lowerQueryUrl = 'https://oer.example.org/books/query?ref=a'

    // Upsert paired lectures, drills, and concept lab cache entries differing ONLY in path case or query case
    expect(await asA.mutation(api.learnM4MultimodalStudio.upsertMultimodalArtifact, {
      learningVoidId: seeded.learningVoidId,
      artifactKind: 'audio_milestone_lecture',
      payloadJson: JSON.stringify(buildAudioLecturePayload({ lectureId: 'lec-path-lower', title: 'Lower Path Intro', sourceUrl: lowerPathUrl })),
    })).toMatchObject({ ok: true })
    expect(await asA.mutation(api.learnM4MultimodalStudio.upsertMultimodalArtifact, {
      learningVoidId: seeded.learningVoidId,
      artifactKind: 'audio_milestone_lecture',
      payloadJson: JSON.stringify(buildAudioLecturePayload({ lectureId: 'lec-path-upper', title: 'Upper Path Intro', sourceUrl: upperPathUrl })),
    })).toMatchObject({ ok: true })
    expect(await asA.mutation(api.learnM4MultimodalStudio.upsertMultimodalArtifact, {
      learningVoidId: seeded.learningVoidId,
      objectiveId: seeded.objIndependent,
      artifactKind: 'maintenance_drill_card',
      payloadJson: JSON.stringify(buildDrillCardPayload({ cardId: 'card-path-lower', sourceUrl: lowerPathUrl })),
    })).toMatchObject({ ok: true })
    expect(await asA.mutation(api.learnM4MultimodalStudio.upsertMultimodalArtifact, {
      learningVoidId: seeded.learningVoidId,
      objectiveId: seeded.objRetained,
      artifactKind: 'maintenance_drill_card',
      payloadJson: JSON.stringify(buildDrillCardPayload({ cardId: 'card-path-upper', conceptId: 'cond-indep', masteryRung: 'retained', sourceUrl: upperPathUrl })),
    })).toMatchObject({ ok: true })
    expect(await asA.mutation(api.learnM4MultimodalStudio.upsertConceptLabCacheEntry, {
      learningVoidId: seeded.learningVoidId,
      payloadJson: JSON.stringify(buildConceptLabCachePayload({ conceptSlug: 'query-upper', sourceUrl: upperQueryUrl, digestChar: 'c' })),
    })).toMatchObject({ ok: true })
    expect(await asA.mutation(api.learnM4MultimodalStudio.upsertConceptLabCacheEntry, {
      learningVoidId: seeded.learningVoidId,
      payloadJson: JSON.stringify(buildConceptLabCachePayload({ conceptSlug: 'query-lower', sourceUrl: lowerQueryUrl, digestChar: 'd' })),
    })).toMatchObject({ ok: true })

    // Withdraw ONLY /books/Intro via canonical path withdrawal, and withdraw ONLY ?Ref=A via Void source snapshot withdrawal
    // (leaving /books/intro and ?ref=a clear!)
    await t.run(async (ctx) => {
      await withdrawObservedPublicAccess(ctx, { urls: [upperPathUrl], reason: 'noarchive', now: BASE_TIME + 2_000 })
      const qUpperId = await ctx.db.insert('learnSourceIdentities', {
        userId: USER_A.tokenIdentifier,
        learningVoidId: seeded.learningVoidId,
        origin: 'open_database',
        externalKey: 'ext-query-upper',
        canonicalUrl: upperQueryUrl,
        publicLocator: upperQueryUrl,
        tombstonedAt: BASE_TIME + 2_000,
      })
      await ctx.db.insert('learnSourceSnapshots', {
        userId: USER_A.tokenIdentifier,
        learningVoidId: seeded.learningVoidId,
        sourceIdentityId: qUpperId,
        revision: 1,
        status: 'unavailable',
        effectiveStatus: 'unavailable',
        rightsStatus: 'prohibited',
        contentHash: 'sha256:query-upper-withdrawn',
        publicLocator: upperQueryUrl,
        privateLocator: upperQueryUrl,
        createdAt: BASE_TIME,
      })
    })

    // Live reads & drill projection suppress ONLY the withdrawn case variant while preserving the clear case sibling
    const state = await asA.query(api.learnM4MultimodalStudio.getMultimodalStudioState, {
      learningVoidId: seeded.learningVoidId,
    })
    expect(state!.audioLectures.find(l => l.lectureId === 'lec-path-upper')).toMatchObject({ availability: 'source_withdrawn_suppressed', audioUrl: null })
    expect(state!.audioLectures.find(l => l.lectureId === 'lec-path-lower')).toMatchObject({ availability: 'available', title: 'Lower Path Intro' })
    expect(state!.maintenanceDrillQueue.selectedCards.map(c => c.cardId)).toEqual(['card-path-lower'])
    expect(state!.maintenanceDrillQueue.excludedReasons).toEqual(expect.arrayContaining([
      { cardId: 'card-path-upper', conceptId: 'cond-indep', reason: 'source_withdrawn_suppressed' },
    ]))
    expect(state!.conceptLabCacheEntries.find(e => e.conceptSlug === 'query-upper')).toMatchObject({ availability: 'source_withdrawn_suppressed', cacheHitValid: false })
    expect(state!.conceptLabCacheEntries.find(e => e.conceptSlug === 'query-lower')).toMatchObject({ availability: 'available', cacheHitValid: true })

    // Off-mode owner export suppresses /books/Intro and ?Ref=A while keeping /books/intro and ?ref=a available!
    m4Flags.enabled = false
    const authId = await authorizeExport(asA)
    const expArtifacts = await asA.query(api.dataExport.getUserDataPage, {
      collection: 'learnM4MultimodalArtifacts', authorizationId: authId, paginationOpts: { cursor: null, numItems: 10 },
    })
    const artifactAvail = new Map((expArtifacts.page as Array<Record<string, unknown>>).map(r => [String(r.artifactKey), r.availability]))
    expect(artifactAvail.get('lec-path-upper')).toBe('source_withdrawn_suppressed')
    expect(artifactAvail.get('lec-path-lower')).toBe('available')

    const expDrills = await asA.query(api.dataExport.getUserDataPage, {
      collection: 'learnM4MaintenanceDrillStates', authorizationId: authId, paginationOpts: { cursor: null, numItems: 10 },
    })
    const drillAvail = new Map((expDrills.page as Array<Record<string, unknown>>).map(r => [String(r.cardId), r.availability]))
    expect(drillAvail.get('card-path-upper')).toBe('source_withdrawn_suppressed')
    expect(drillAvail.get('card-path-lower')).toBe('available')

    const expCaches = await asA.query(api.dataExport.getUserDataPage, {
      collection: 'learnM4ConceptLabCache', authorizationId: authId, paginationOpts: { cursor: null, numItems: 10 },
    })
    const cacheAvail = new Map((expCaches.page as Array<Record<string, unknown>>).map(r => [String(r.conceptSlug), r.availability]))
    expect(cacheAvail.get('query-upper')).toBe('source_withdrawn_suppressed')
    expect(cacheAvail.get('query-lower')).toBe('available')

    // Reverse direction on a fresh Void: withdrawing /books/alpha suppresses /books/alpha without suppressing /books/Alpha
    m4Flags.enabled = true
    const t2 = convexTest(schema, modules)
    const seeded2 = await seedStudioOwner(t2, USER_A, { planTier: 'studio' })
    const asA2 = t2.withIdentity(USER_A)
    const lowerAlpha = 'https://oer.example.org/books/alpha'
    const upperAlpha = 'https://oer.example.org/books/Alpha'
    expect(await asA2.mutation(api.learnM4MultimodalStudio.upsertMultimodalArtifact, {
      learningVoidId: seeded2.learningVoidId, objectiveId: seeded2.objIndependent, artifactKind: 'maintenance_drill_card',
      payloadJson: JSON.stringify(buildDrillCardPayload({ cardId: 'card-alpha-lower', sourceUrl: lowerAlpha })),
    })).toMatchObject({ ok: true })
    expect(await asA2.mutation(api.learnM4MultimodalStudio.upsertMultimodalArtifact, {
      learningVoidId: seeded2.learningVoidId, objectiveId: seeded2.objRetained, artifactKind: 'maintenance_drill_card',
      payloadJson: JSON.stringify(buildDrillCardPayload({ cardId: 'card-alpha-upper', conceptId: 'cond-indep', masteryRung: 'retained', sourceUrl: upperAlpha })),
    })).toMatchObject({ ok: true })
    await t2.run(async (ctx) => {
      await withdrawObservedPublicAccess(ctx, { urls: [lowerAlpha], reason: 'noarchive', now: BASE_TIME + 3_000 })
    })
    const state2 = await asA2.query(api.learnM4MultimodalStudio.getMultimodalStudioState, { learningVoidId: seeded2.learningVoidId })
    expect(state2!.maintenanceDrillQueue.selectedCards.map(c => c.cardId)).toEqual(['card-alpha-upper'])
    expect(state2!.maintenanceDrillQueue.excludedReasons).toEqual(expect.arrayContaining([
      { cardId: 'card-alpha-lower', conceptId: 'base-rate-dominance', reason: 'source_withdrawn_suppressed' },
    ]))
  })

  test('M4 Exit Finding #2 regression: off-mode rollback dataExport suppresses Multimodal Studio drills via legacy sourceSnapshotIdsJson, ladder source_excerpt, and .take(N+1) overflow', async () => {
    m4Flags.enabled = true
    const t = convexTest(schema, modules)
    const seeded = await seedStudioOwner(t, USER_A, { planTier: 'studio' })
    const asA = t.withIdentity(USER_A)

    // Upsert two maintenance drills backed by unaffected SOURCE_B (direct URLs stay clean!)
    expect(await asA.mutation(api.learnM4MultimodalStudio.upsertMultimodalArtifact, {
      learningVoidId: seeded.learningVoidId,
      objectiveId: seeded.objIndependent,
      artifactKind: 'maintenance_drill_card',
      payloadJson: JSON.stringify(buildDrillCardPayload({ cardId: 'card-rollback-legacy', sourceUrl: SOURCE_B })),
    })).toMatchObject({ ok: true })
    expect(await asA.mutation(api.learnM4MultimodalStudio.upsertMultimodalArtifact, {
      learningVoidId: seeded.learningVoidId,
      objectiveId: seeded.objRetained,
      artifactKind: 'maintenance_drill_card',
      payloadJson: JSON.stringify(buildDrillCardPayload({ cardId: 'card-rollback-excerpt', conceptId: 'cond-indep', masteryRung: 'retained', sourceUrl: SOURCE_B })),
    })).toMatchObject({ ok: true })

    const legacyUrl = 'https://oer.example.org/rollback/legacy-basis-only'
    const excerptUrl = 'https://oer.example.org/rollback/ladder-excerpt-only'

    const { legacySnapId, excerptSnapId } = await t.run(async (ctx) => {
      const m = await seedMeasurementStorage(ctx, USER_A.tokenIdentifier)
      const responseTemplate = (await ctx.db.get(m.rows.learnResponses))!
      const { _id: _rId, _creationTime: _rCt, ...respRest } = responseTemplate
      if (!('contextPins' in respRest) || respRest.contextPins.kind !== 'session') throw new Error('expected session response')
      const subId = await ctx.db.insert('learnResponses', {
        ...respRest,
        learningVoidId: seeded.learningVoidId,
        blueprintRevisionId: seeded.blueprintRevisionId,
        objectiveId: seeded.objIndependent,
      })
      const legacyIdentityId = await ctx.db.insert('learnSourceIdentities', {
        userId: USER_A.tokenIdentifier, learningVoidId: seeded.learningVoidId, origin: 'open_database',
        externalKey: 'ext-rollback-legacy', canonicalUrl: legacyUrl, publicLocator: legacyUrl,
      })
      const legacySnapId = await ctx.db.insert('learnSourceSnapshots', {
        userId: USER_A.tokenIdentifier, learningVoidId: seeded.learningVoidId, sourceIdentityId: legacyIdentityId,
        revision: 1, status: 'user_accepted', effectiveStatus: 'user_accepted', rightsStatus: 'permitted',
        contentHash: 'sha256:rollback-legacy-digest', publicLocator: legacyUrl, privateLocator: legacyUrl, createdAt: BASE_TIME,
      })
      const attemptId = await ctx.db.insert('masteryAttempts', {
        userId: USER_A.tokenIdentifier, blueprintRevisionId: seeded.blueprintRevisionId, objectiveId: seeded.objIndependent,
        kind: 'independent_application', attemptedAt: BASE_TIME - 5_000, idempotencyKey: 'att-rollback-legacy-1',
        serverScorePercent: 92, response: 'Legacy attempt referencing snapshot only via sourceSnapshotIdsJson.',
        usedHint: false, usedReveal: false, allEssentialCriteriaMet: true, masteryStateBefore: 'guided', masteryStateAfter: 'independent',
        sourceSnapshotIdsJson: JSON.stringify([legacySnapId]),
      })
      await ctx.db.patch(seeded.ladderIndependentId, {
        independentBasis: [{
          attemptId, submissionId: subId, caseId: m.rows.learnAssessmentCases,
          acceptedAtUtcMs: BASE_TIME - 5_000, scoreCommittedAtUtcMs: BASE_TIME - 4_000, sequence: 1,
        }],
      })

      const excerptIdentityId = await ctx.db.insert('learnSourceIdentities', {
        userId: USER_A.tokenIdentifier, learningVoidId: seeded.learningVoidId, origin: 'open_database',
        externalKey: 'ext-rollback-excerpt', canonicalUrl: excerptUrl, publicLocator: excerptUrl,
      })
      const excerptSnapId = await ctx.db.insert('learnSourceSnapshots', {
        userId: USER_A.tokenIdentifier, learningVoidId: seeded.learningVoidId, sourceIdentityId: excerptIdentityId,
        revision: 1, status: 'user_accepted', effectiveStatus: 'user_accepted', rightsStatus: 'permitted',
        contentHash: 'sha256:rollback-excerpt-digest', publicLocator: excerptUrl, privateLocator: excerptUrl, createdAt: BASE_TIME,
      })
      const excerptId = await ctx.db.insert('learnSourceExcerpts', {
        userId: USER_A.tokenIdentifier, sourceSnapshotId: excerptSnapId, locator: 'sec-2.1', rightsStatus: 'permitted',
      })
      await ctx.db.insert('learnMasteryLadderDependencies', {
        userId: USER_A.tokenIdentifier, ladderRecordId: seeded.ladderRetainedId, learningVoidId: seeded.learningVoidId,
        dependencyKind: 'source_excerpt', sourceExcerptId: excerptId, pinnedRevision: 1, createdAt: BASE_TIME - 4_000,
      })
      return { legacySnapId, excerptSnapId }
    })

    // Sanity check before withdrawal: both drills available in live Studio AND off-mode dataExport
    const liveBefore = await asA.query(api.learnM4MultimodalStudio.getMultimodalStudioState, { learningVoidId: seeded.learningVoidId })
    expect(liveBefore!.maintenanceDrillQueue.selectedCards.map(c => c.cardId).sort()).toEqual(['card-rollback-excerpt', 'card-rollback-legacy'])

    // Withdraw ONLY the legacy attempt snapshot URL and the ladder excerpt snapshot URL (direct SOURCE_B remains clear!)
    await t.run(async (ctx) => {
      await withdrawObservedPublicAccess(ctx, { urls: [legacyUrl, excerptUrl], reason: 'noarchive', now: BASE_TIME + 5_000 })
    })

    // Live Studio suppresses BOTH drills
    const liveAfter = await asA.query(api.learnM4MultimodalStudio.getMultimodalStudioState, { learningVoidId: seeded.learningVoidId })
    expect(liveAfter!.maintenanceDrillQueue.selectedCards).toEqual([])
    expect(liveAfter!.maintenanceDrillQueue.excludedReasons).toEqual(expect.arrayContaining([
      { cardId: 'card-rollback-legacy', conceptId: 'base-rate-dominance', reason: 'source_withdrawn_suppressed' },
      { cardId: 'card-rollback-excerpt', conceptId: 'cond-indep', reason: 'source_withdrawn_suppressed' },
    ]))

    // Off-mode rollback dataExport MUST ALSO suppress BOTH drills!
    m4Flags.enabled = false
    const authId = await authorizeExport(asA)
    const exported = await asA.query(api.dataExport.getUserDataPage, {
      collection: 'learnM4MaintenanceDrillStates', authorizationId: authId, paginationOpts: { cursor: null, numItems: 10 },
    })
    const availByCard = new Map((exported.page as Array<Record<string, unknown>>).map(r => [String(r.cardId), r.availability]))
    expect(availByCard.get('card-rollback-legacy')).toBe('source_withdrawn_suppressed')
    expect(availByCard.get('card-rollback-excerpt')).toBe('source_withdrawn_suppressed')

    // Overflow fail-closed test: > 32 learnMasteryLadderDependencies on a clean objective suppresses BOTH live Studio AND off-mode export!
    const tOverflow = convexTest(schema, modules)
    const seededOv = await seedStudioOwner(tOverflow, USER_A, { planTier: 'studio' })
    const asOv = tOverflow.withIdentity(USER_A)
    m4Flags.enabled = true
    expect(await asOv.mutation(api.learnM4MultimodalStudio.upsertMultimodalArtifact, {
      learningVoidId: seededOv.learningVoidId, objectiveId: seededOv.objIndependent, artifactKind: 'maintenance_drill_card',
      payloadJson: JSON.stringify(buildDrillCardPayload({ cardId: 'card-dep-overflow', sourceUrl: SOURCE_B })),
    })).toMatchObject({ ok: true })
    await tOverflow.run(async (ctx) => {
      const cleanId = await ctx.db.insert('learnSourceIdentities', {
        userId: USER_A.tokenIdentifier, learningVoidId: seededOv.learningVoidId, origin: 'folder_document', externalKey: 'ov-doc',
      })
      const cleanSnap = await ctx.db.insert('learnSourceSnapshots', {
        userId: USER_A.tokenIdentifier, learningVoidId: seededOv.learningVoidId, sourceIdentityId: cleanId,
        revision: 1, status: 'user_accepted', effectiveStatus: 'user_accepted', rightsStatus: 'permitted', createdAt: BASE_TIME,
      })
      for (let i = 0; i < 33; i++) {
        await ctx.db.insert('learnMasteryLadderDependencies', {
          userId: USER_A.tokenIdentifier, ladderRecordId: seededOv.ladderIndependentId, learningVoidId: seededOv.learningVoidId,
          dependencyKind: 'source_snapshot', sourceSnapshotId: cleanSnap, pinnedRevision: 1, createdAt: BASE_TIME + i,
        })
      }
    })
    const ovLive = await asOv.query(api.learnM4MultimodalStudio.getMultimodalStudioState, { learningVoidId: seededOv.learningVoidId })
    expect(ovLive!.maintenanceDrillQueue.selectedCards).toEqual([])
    m4Flags.enabled = false
    const ovAuth = await authorizeExport(asOv)
    const ovExport = await asOv.query(api.dataExport.getUserDataPage, {
      collection: 'learnM4MaintenanceDrillStates', authorizationId: ovAuth, paginationOpts: { cursor: null, numItems: 10 },
    })
    expect((ovExport.page[0] as Record<string, unknown>).availability).toBe('source_withdrawn_suppressed')
    expect(legacySnapId).toBeTruthy()
    expect(excerptSnapId).toBeTruthy()
  })

  test('M4 Exit Finding #3 regression: enforces stored Learn #20 comparison (rubric, held-out items/blocks, CJK, symbol-only, split-field) at admission and projection', async () => {
    m4Flags.enabled = true
    const t = convexTest(schema, modules)
    const seeded = await seedStudioOwner(t, USER_A, { planTier: 'studio' })
    const asA = t.withIdentity(USER_A)

    const heldOutLatin = 'Derive the posterior odds ratio for rare clinical screenings with asymmetric false alarms'
    const heldOutCjk = '评估奇异值分解误差上界条件'
    const heldOutSymbols = '⊕⊗≡≠⇒'
    const splitHalfA = 'Compute Lagrange multiplier stability'
    const splitHalfB = 'along constrained parabolic manifolds'
    const heldOutSplitFull = `${splitHalfA} ${splitHalfB}`

    // Seed stored objective rubric + held-out sessionContent block + held-out measurement item & scoring spec
    await t.run(async (ctx) => {
      await ctx.db.patch(seeded.objIndependent, {
        assessmentContract: {
          version: 'learn-v2.assessment.v1',
          kind: 'machine_checkable',
          responseFormat: 'short_text',
          instructions: heldOutLatin,
          passingScorePercent: 80,
          criteria: [
            { key: 'cjk_bound', description: heldOutCjk, weightPercent: 50 },
            { key: 'symbol_seq', description: heldOutSymbols, weightPercent: 50 },
          ],
        },
      })
      const planId = await ctx.db.insert('studyPlans', {
        userId: USER_A.tokenIdentifier, learningVoidId: seeded.learningVoidId, revision: 1, createdAt: BASE_TIME,
      })
      const planRevId = await ctx.db.insert('studyPlanRevisions', {
        userId: USER_A.tokenIdentifier, learningVoidId: seeded.learningVoidId, studyPlanId: planId,
        revision: 1, recordRevision: 1, blueprintRevisionId: seeded.blueprintRevisionId, blueprintRecordRevision: 1,
        status: 'active', timezone: 'UTC', createdAt: BASE_TIME, updatedAt: BASE_TIME,
      })
      const sessionId = await ctx.db.insert('studySessions', {
        userId: USER_A.tokenIdentifier, studyPlanRevisionId: planRevId, primaryObjectiveId: seeded.objIndependent,
        status: 'ready', revision: 1, scheduledStartAt: BASE_TIME,
      })
      const contentId = await ctx.db.insert('sessionContent', {
        userId: USER_A.tokenIdentifier, studySessionId: sessionId, blueprintRevisionId: seeded.blueprintRevisionId,
        revision: 1, status: 'published', createdAt: BASE_TIME,
      })
      await ctx.db.insert('sessionContentBlocks', {
        userId: USER_A.tokenIdentifier, sessionContentId: contentId, order: 0,
        kind: 'independent_application',
        content: heldOutSplitFull,
      })
    })

    // 1. Admission rejects stored rubric / punctuation-normalized echo, CJK echo, symbol-only echo, and split-field display-order echo!
    await expect(asA.mutation(api.learnM4MultimodalStudio.upsertMultimodalArtifact, {
      learningVoidId: seeded.learningVoidId,
      artifactKind: 'audio_milestone_lecture',
      payloadJson: JSON.stringify(buildAudioLecturePayload({
        lectureId: 'lec-echo-latin',
        title: 'Derive the posterior odds ratio, for rare clinical screenings — with asymmetric false alarms!',
        sourceUrl: SOURCE_B,
      })),
    })).rejects.toThrow(/Standard #20/)

    await expect(asA.mutation(api.learnM4MultimodalStudio.upsertMultimodalArtifact, {
      learningVoidId: seeded.learningVoidId,
      artifactKind: 'audio_milestone_lecture',
      payloadJson: JSON.stringify(buildAudioLecturePayload({
        lectureId: 'lec-echo-cjk',
        title: `关于 ${heldOutCjk} 的复习`,
        sourceUrl: SOURCE_B,
      })),
    })).rejects.toThrow(/Standard #20/)

    await expect(asA.mutation(api.learnM4MultimodalStudio.upsertMultimodalArtifact, {
      learningVoidId: seeded.learningVoidId,
      artifactKind: 'audio_milestone_lecture',
      payloadJson: JSON.stringify(buildAudioLecturePayload({
        lectureId: 'lec-echo-symbol',
        title: `Operator trace ${heldOutSymbols} review`,
        sourceUrl: SOURCE_B,
      })),
    })).rejects.toThrow(/Standard #20/)

    // Split-field display-order concatenation across conceptLabel + explanation on maintenance drill MUST be rejected at admission!
    await expect(asA.mutation(api.learnM4MultimodalStudio.upsertMultimodalArtifact, {
      learningVoidId: seeded.learningVoidId,
      objectiveId: seeded.objIndependent,
      artifactKind: 'maintenance_drill_card',
      conceptLabel: splitHalfA,
      explanation: splitHalfB,
      payloadJson: JSON.stringify({
        ...buildDrillCardPayload({ cardId: 'card-split-echo', sourceUrl: SOURCE_B }),
        prompt: splitHalfB,
      }),
    })).rejects.toThrow(/Standard #20/)

    // 2. Clean artifacts admit successfully, then post-admission stored held-out item suppresses ONLY the echoing artifact at projection & rating!
    const cleanDrill = await asA.mutation(api.learnM4MultimodalStudio.upsertMultimodalArtifact, {
      learningVoidId: seeded.learningVoidId,
      objectiveId: seeded.objIndependent,
      artifactKind: 'maintenance_drill_card',
      conceptLabel: 'Vector projection',
      explanation: 'Verify orthogonality via inner product.',
      payloadJson: JSON.stringify({
        ...buildDrillCardPayload({ cardId: 'card-post-admit-echo', sourceUrl: SOURCE_B }),
        prompt: 'Explain why orthogonal projections minimize Euclidean residual norm.',
      }),
    })
    expect(cleanDrill).toMatchObject({ ok: true })
    const cleanUntouchedDrill = await asA.mutation(api.learnM4MultimodalStudio.upsertMultimodalArtifact, {
      learningVoidId: seeded.learningVoidId,
      objectiveId: seeded.objRetained,
      artifactKind: 'maintenance_drill_card',
      payloadJson: JSON.stringify(buildDrillCardPayload({ cardId: 'card-still-clean', conceptId: 'cond-indep', masteryRung: 'retained', sourceUrl: SOURCE_B })),
    })
    expect(cleanUntouchedDrill).toMatchObject({ ok: true })

    // Post-admission: a held-out assessment item is later stored matching the split display order of card-post-admit-echo
    await t.run(async (ctx) => {
      const m = await seedMeasurementStorage(ctx, USER_A.tokenIdentifier)
      const itemTpl = (await ctx.db.get(m.rows.learnMeasurementItems))!
      const { _id: _iId, _creationTime: _iCt, ...itemRest } = itemTpl
      await ctx.db.insert('learnMeasurementItems', {
        ...itemRest,
        learningVoidId: seeded.learningVoidId,
        blueprintRevisionId: seeded.blueprintRevisionId,
        objectiveId: seeded.objIndependent,
        prompt: 'Vector projection Explain why orthogonal projections minimize Euclidean residual norm.',
      })
    })

    // Projection suppresses card-post-admit-echo while keeping card-still-clean available!
    const projectedState = await asA.query(api.learnM4MultimodalStudio.getMultimodalStudioState, { learningVoidId: seeded.learningVoidId })
    expect(projectedState!.maintenanceDrillQueue.selectedCards.map(c => c.cardId)).toEqual(['card-still-clean'])
    expect(projectedState!.maintenanceDrillItems.map(i => i.card.cardId)).toEqual(['card-still-clean'])
    expect(JSON.stringify(projectedState)).not.toContain('Euclidean residual norm')

    // Rating the now-echoing drill fails closed with standard20_isolation_suppressed!
    expect(await asA.mutation(api.learnM4MultimodalStudio.recordMaintenanceDrillRating, {
      learningVoidId: seeded.learningVoidId,
      blueprintRevisionId: seeded.blueprintRevisionId,
      objectiveId: seeded.objIndependent,
      cardId: 'card-post-admit-echo',
      quality: 4,
    })).toMatchObject({ ok: false, reason: 'standard20_isolation_suppressed' })
  })

  test('Stage 0 Tier 1 #1 & Tier 2 #3 regression: catches stored #20 rubric/prompt/ordered-spec echoes in sourceDependencies attribution and license at admission and read projection', async () => {
    m4Flags.enabled = true
    const t = convexTest(schema, modules)
    const seeded = await seedStudioOwner(t, USER_A, { planTier: 'studio' })
    const asA = t.withIdentity(USER_A)

    const heldOutAttributionEcho = 'Verify marginal likelihood convergence under non-stationary prior shifts'
    const heldOutOrderedStep = 'Sort spectral eigenvalues before computing truncated pseudoinverse'
    const postAdmitAttributionText = 'OpenStax Editorial Team — Bayesian Calibration Monograph'
    const postAdmitLicenseText = 'Custom Academic Attribution License Revision Seven'

    // Seed stored objective rubric + ordered scoring spec expected sequence
    await t.run(async (ctx) => {
      await ctx.db.patch(seeded.objIndependent, {
        assessmentContract: {
          version: 'learn-v2.assessment.v1',
          kind: 'machine_checkable',
          responseFormat: 'short_text',
          instructions: heldOutAttributionEcho,
          passingScorePercent: 80,
          criteria: [{ key: 'conv', description: heldOutAttributionEcho, weightPercent: 100 }],
        },
      })
      const m = await seedMeasurementStorage(ctx, USER_A.tokenIdentifier)
      const specTpl = (await ctx.db.get(m.rows.learnMeasurementScoringSpecs))!
      const { _id: _sId, _creationTime: _sCt, ...specRest } = specTpl
      await ctx.db.insert('learnMeasurementScoringSpecs', {
        ...specRest,
        learningVoidId: seeded.learningVoidId,
        blueprintRevisionId: seeded.blueprintRevisionId,
        objectiveId: seeded.objIndependent,
        evidenceStatus: 'available',
        payload: {
          kind: 'ordered',
          expected: ['Normalize baseline vector', heldOutOrderedStep],
          normalizationVersion: 'normalize.v1',
        },
        referenceSolution: 'Ordered solution reference.',
      })
    })

    // 1. Admission MUST reject stored #20 rubric echo in sourceDependencies[].attribution
    await expect(asA.mutation(api.learnM4MultimodalStudio.upsertMultimodalArtifact, {
      learningVoidId: seeded.learningVoidId,
      artifactKind: 'audio_milestone_lecture',
      payloadJson: JSON.stringify({
        ...buildAudioLecturePayload({ lectureId: 'lec-attr-echo', sourceUrl: SOURCE_B }),
        sourceDependencies: [{
          canonicalUrl: SOURCE_B,
          license: 'CC-BY-4.0',
          attribution: heldOutAttributionEcho,
        }],
      }),
    })).rejects.toThrow(/Standard #20/)

    // 2. Admission MUST reject stored ordered scoring spec expected string in sourceDependencies[].license
    await expect(asA.mutation(api.learnM4MultimodalStudio.upsertMultimodalArtifact, {
      learningVoidId: seeded.learningVoidId,
      artifactKind: 'audio_milestone_lecture',
      payloadJson: JSON.stringify({
        ...buildAudioLecturePayload({ lectureId: 'lec-lic-ordered-echo', sourceUrl: SOURCE_B }),
        sourceDependencies: [{
          canonicalUrl: SOURCE_B,
          license: heldOutOrderedStep,
          attribution: 'Clean Attribution Name',
        }],
      }),
    })).rejects.toThrow(/Standard #20/)

    // 3. Admit clean lectures first, then add stored #20 rubric & ordered spec matching their attribution/license post-admission
    expect(await asA.mutation(api.learnM4MultimodalStudio.upsertMultimodalArtifact, {
      learningVoidId: seeded.learningVoidId,
      artifactKind: 'audio_milestone_lecture',
      payloadJson: JSON.stringify({
        ...buildAudioLecturePayload({ lectureId: 'lec-post-attr', sourceUrl: SOURCE_B }),
        sourceDependencies: [{
          canonicalUrl: SOURCE_B,
          license: 'CC-BY-4.0',
          attribution: postAdmitAttributionText,
        }],
      }),
    })).toMatchObject({ ok: true })
    expect(await asA.mutation(api.learnM4MultimodalStudio.upsertMultimodalArtifact, {
      learningVoidId: seeded.learningVoidId,
      artifactKind: 'audio_milestone_lecture',
      payloadJson: JSON.stringify({
        ...buildAudioLecturePayload({ lectureId: 'lec-post-lic', sourceUrl: SOURCE_B }),
        sourceDependencies: [{
          canonicalUrl: SOURCE_B,
          license: postAdmitLicenseText,
          attribution: 'OpenStax Clean Author',
        }],
      }),
    })).toMatchObject({ ok: true })
    expect(await asA.mutation(api.learnM4MultimodalStudio.upsertMultimodalArtifact, {
      learningVoidId: seeded.learningVoidId,
      artifactKind: 'audio_milestone_lecture',
      payloadJson: JSON.stringify(buildAudioLecturePayload({ lectureId: 'lec-post-clean', sourceUrl: SOURCE_B })),
    })).toMatchObject({ ok: true })

    // Post-admission: store held-out rubric matching postAdmitAttributionText AND ordered spec matching postAdmitLicenseText
    await t.run(async (ctx) => {
      await ctx.db.patch(seeded.objRetained, {
        assessmentContract: {
          version: 'learn-v2.assessment.v1',
          kind: 'machine_checkable',
          responseFormat: 'short_text',
          instructions: postAdmitAttributionText,
          passingScorePercent: 80,
          criteria: [{ key: 'attr_match', description: postAdmitAttributionText, weightPercent: 100 }],
        },
      })
      const m = await seedMeasurementStorage(ctx, USER_A.tokenIdentifier)
      const specTpl = (await ctx.db.get(m.rows.learnMeasurementScoringSpecs))!
      const { _id: _sId, _creationTime: _sCt, ...specRest } = specTpl
      await ctx.db.insert('learnMeasurementScoringSpecs', {
        ...specRest,
        learningVoidId: seeded.learningVoidId,
        blueprintRevisionId: seeded.blueprintRevisionId,
        objectiveId: seeded.objRetained,
        evidenceStatus: 'available',
        payload: {
          kind: 'ordered',
          expected: [postAdmitLicenseText],
          normalizationVersion: 'normalize.v1',
        },
        referenceSolution: 'Post-admission ordered solution.',
      })
    })

    // Read projection MUST suppress BOTH echoing lectures while keeping the clean lecture available!
    const projected = await asA.query(api.learnM4MultimodalStudio.getMultimodalStudioState, {
      learningVoidId: seeded.learningVoidId,
    })
    expect(projected!.audioLectures.map(l => l.lectureId)).toEqual(['lec-post-clean'])
    const serialized = JSON.stringify(projected)
    expect(serialized).not.toContain(postAdmitAttributionText)
    expect(serialized).not.toContain(postAdmitLicenseText)
  })

  test('Stage 0 Tier 1 #3 regression: recordOralTeachBackFeedback fails closed on parent prompt objective-ladder withdrawal and dependency overflow', async () => {
    m4Flags.enabled = true
    const t = convexTest(schema, modules)
    const seeded = await seedStudioOwner(t, USER_A, { planTier: 'studio' })
    const asA = t.withIdentity(USER_A)

    // Persist a T2 (zero direct sourceDependencies) oral prompt bound to seeded.objIndependent
    expect(await asA.mutation(api.learnM4MultimodalStudio.upsertMultimodalArtifact, {
      learningVoidId: seeded.learningVoidId,
      objectiveId: seeded.objIndependent,
      artifactKind: 'oral_teach_back_prompt',
      payloadJson: JSON.stringify({
        ...buildOralPromptPayload({ promptId: 'speak-ladder-prompt', sourceUrl: SOURCE_B }),
        provenanceTier: 'T2',
        rightsDependent: false,
        sourceDependencies: [],
      }),
    })).toMatchObject({ ok: true })

    // Attach a source excerpt dependency ONLY on objIndependent's mastery ladder and withdraw its URL
    const ladderOnlyUrl = 'https://oer.example.org/oral-ladder/excerpt-only'
    await t.run(async (ctx) => {
      const id = await ctx.db.insert('learnSourceIdentities', {
        userId: USER_A.tokenIdentifier, learningVoidId: seeded.learningVoidId, origin: 'open_database',
        externalKey: 'ext-oral-ladder-only', canonicalUrl: ladderOnlyUrl, publicLocator: ladderOnlyUrl,
      })
      const snap = await ctx.db.insert('learnSourceSnapshots', {
        userId: USER_A.tokenIdentifier, learningVoidId: seeded.learningVoidId, sourceIdentityId: id,
        revision: 1, status: 'user_accepted', effectiveStatus: 'user_accepted', rightsStatus: 'permitted',
        publicLocator: ladderOnlyUrl, privateLocator: ladderOnlyUrl, createdAt: BASE_TIME,
      })
      const excerpt = await ctx.db.insert('learnSourceExcerpts', {
        userId: USER_A.tokenIdentifier, sourceSnapshotId: snap, locator: 'oral:sec-1', rightsStatus: 'permitted',
      })
      await ctx.db.insert('learnMasteryLadderDependencies', {
        userId: USER_A.tokenIdentifier, ladderRecordId: seeded.ladderIndependentId, learningVoidId: seeded.learningVoidId,
        dependencyKind: 'source_excerpt', sourceExcerptId: excerpt, pinnedRevision: 1, createdAt: BASE_TIME,
      })
      await withdrawObservedPublicAccess(ctx, { urls: [ladderOnlyUrl], reason: 'noarchive', now: BASE_TIME + 2_000 })
    })

    // Recording oral feedback MUST fail closed with source_withdrawn_suppressed and persist zero feedback rows!
    expect(await asA.mutation(api.learnM4MultimodalStudio.recordOralTeachBackFeedback, {
      learningVoidId: seeded.learningVoidId,
      payloadJson: JSON.stringify({
        ...buildOralFeedbackPayload({ feedbackId: 'speak-fb-ladder-blocked', promptId: 'speak-ladder-prompt', sourceUrl: SOURCE_B }),
        provenanceTier: 'T2',
        rightsDependent: false,
        sourceDependencies: [],
      }),
    })).toMatchObject({ ok: false, enabled: true, reason: 'source_withdrawn_suppressed' })

    // Also test > 32 learnMasteryLadderDependencies overflow on a separate objective prompt
    expect(await asA.mutation(api.learnM4MultimodalStudio.upsertMultimodalArtifact, {
      learningVoidId: seeded.learningVoidId,
      objectiveId: seeded.objRetained,
      artifactKind: 'oral_teach_back_prompt',
      payloadJson: JSON.stringify({
        ...buildOralPromptPayload({ promptId: 'speak-overflow-prompt', sourceUrl: SOURCE_B }),
        provenanceTier: 'T2',
        rightsDependent: false,
        sourceDependencies: [],
      }),
    })).toMatchObject({ ok: true })
    await t.run(async (ctx) => {
      const cleanId = await ctx.db.insert('learnSourceIdentities', {
        userId: USER_A.tokenIdentifier, learningVoidId: seeded.learningVoidId, origin: 'folder_document', externalKey: 'oral-ov-doc',
      })
      const cleanSnap = await ctx.db.insert('learnSourceSnapshots', {
        userId: USER_A.tokenIdentifier, learningVoidId: seeded.learningVoidId, sourceIdentityId: cleanId,
        revision: 1, status: 'user_accepted', effectiveStatus: 'user_accepted', rightsStatus: 'permitted', createdAt: BASE_TIME,
      })
      for (let i = 0; i < 33; i++) {
        await ctx.db.insert('learnMasteryLadderDependencies', {
          userId: USER_A.tokenIdentifier, ladderRecordId: seeded.ladderRetainedId, learningVoidId: seeded.learningVoidId,
          dependencyKind: 'source_snapshot', sourceSnapshotId: cleanSnap, pinnedRevision: 1, createdAt: BASE_TIME + i,
        })
      }
    })
    expect(await asA.mutation(api.learnM4MultimodalStudio.recordOralTeachBackFeedback, {
      learningVoidId: seeded.learningVoidId,
      payloadJson: JSON.stringify({
        ...buildOralFeedbackPayload({ feedbackId: 'speak-fb-overflow-blocked', promptId: 'speak-overflow-prompt', sourceUrl: SOURCE_B }),
        provenanceTier: 'T2',
        rightsDependent: false,
        sourceDependencies: [],
      }),
    })).toMatchObject({ ok: false, enabled: true, reason: 'source_withdrawn_suppressed' })

    const feedbackRows = await t.run(async ctx =>
      (await ctx.db.query('learnM4MultimodalArtifacts').collect()).filter(r => r.artifactKind === 'oral_teach_back_feedback'),
    )
    expect(feedbackRows).toHaveLength(0)
  })

  test('Astra P1 #2 regression: stored #20 guard scans visible fallback conceptId/conceptIds/conceptSlug labels and complete short-token ordered answer sequences at admission and read projection', async () => {
    m4Flags.enabled = true
    const t = convexTest(schema, modules)
    const seeded = await seedStudioOwner(t, USER_A, { planTier: 'studio' })
    const asA = t.withIdentity(USER_A)

    // Seed stored objective rubric criterion "Normalize baseline vector" AND ordered scoring spec
    // with 4 short tokens (< 12 chars each!): ['prophase', 'metaphase', 'anaphase', 'telophase'].
    await t.run(async (ctx) => {
      await ctx.db.patch(seeded.objIndependent, {
        assessmentContract: {
          version: 'learn-v2.assessment.v1',
          kind: 'machine_checkable',
          responseFormat: 'short_text',
          instructions: 'Apply unit-norm scaling before computing covariance.',
          passingScorePercent: 80,
          criteria: [{ key: 'norm_vec', description: 'Normalize baseline vector', weightPercent: 100 }],
        },
      })
      const m = await seedMeasurementStorage(ctx, USER_A.tokenIdentifier)
      const specTpl = (await ctx.db.get(m.rows.learnMeasurementScoringSpecs))!
      const { _id: _sId, _creationTime: _sCt, ...specRest } = specTpl
      await ctx.db.insert('learnMeasurementScoringSpecs', {
        ...specRest,
        learningVoidId: seeded.learningVoidId,
        blueprintRevisionId: seeded.blueprintRevisionId,
        objectiveId: seeded.objIndependent,
        evidenceStatus: 'available',
        payload: {
          kind: 'ordered',
          expected: ['prophase', 'metaphase', 'anaphase', 'telophase'],
          normalizationVersion: 'normalize.v1',
        },
        referenceSolution: 'Complete mitotic phase progression.',
      })
    })

    // 1a. Admission rejects stored rubric criterion placed in fallback conceptId (with conceptLabel omitted)!
    await expect(asA.mutation(api.learnM4MultimodalStudio.upsertMultimodalArtifact, {
      learningVoidId: seeded.learningVoidId,
      objectiveId: seeded.objIndependent,
      artifactKind: 'maintenance_drill_card',
      payloadJson: JSON.stringify(buildDrillCardPayload({
        cardId: 'card-concept-id-echo',
        conceptId: 'normalize-baseline-vector',
        sourceUrl: SOURCE_B,
      })),
    })).rejects.toThrow(/Standard #20/)

    // 1b. Admission rejects concept-prefixed conceptId ("concept-normalize-baseline-vector") & audio conceptIds!
    await expect(asA.mutation(api.learnM4MultimodalStudio.upsertMultimodalArtifact, {
      learningVoidId: seeded.learningVoidId,
      objectiveId: seeded.objIndependent,
      artifactKind: 'maintenance_drill_card',
      payloadJson: JSON.stringify(buildDrillCardPayload({
        cardId: 'card-concept-prefix-echo',
        conceptId: 'concept-normalize-baseline-vector',
        sourceUrl: SOURCE_B,
      })),
    })).rejects.toThrow(/Standard #20/)

    await expect(asA.mutation(api.learnM4MultimodalStudio.upsertMultimodalArtifact, {
      learningVoidId: seeded.learningVoidId,
      artifactKind: 'audio_milestone_lecture',
      payloadJson: JSON.stringify({
        ...buildAudioLecturePayload({ lectureId: 'lec-concept-ids-echo', sourceUrl: SOURCE_B }),
        conceptIds: ['normalize-baseline-vector'],
      }),
    })).rejects.toThrow(/Standard #20/)

    await expect(asA.mutation(api.learnM4MultimodalStudio.upsertConceptLabCacheEntry, {
      learningVoidId: seeded.learningVoidId,
      payloadJson: JSON.stringify(buildConceptLabCachePayload({
        conceptSlug: 'normalize-baseline-vector',
        sourceUrl: SOURCE_B,
      })),
    })).rejects.toThrow(/Standard #20/)

    // 2a. Admission rejects complete short-token ordered answer sequence in drill explanation (both prose & arrow forms)!
    await expect(asA.mutation(api.learnM4MultimodalStudio.upsertMultimodalArtifact, {
      learningVoidId: seeded.learningVoidId,
      objectiveId: seeded.objIndependent,
      artifactKind: 'maintenance_drill_card',
      explanation: 'First prophase, then metaphase, anaphase, and telophase.',
      payloadJson: JSON.stringify(buildDrillCardPayload({
        cardId: 'card-ordered-prose-echo',
        conceptId: 'mitotic-spindle-review',
        sourceUrl: SOURCE_B,
      })),
    })).rejects.toThrow(/Standard #20/)

    await expect(asA.mutation(api.learnM4MultimodalStudio.upsertMultimodalArtifact, {
      learningVoidId: seeded.learningVoidId,
      objectiveId: seeded.objIndependent,
      artifactKind: 'maintenance_drill_card',
      explanation: 'prophase -> metaphase -> anaphase -> telophase',
      payloadJson: JSON.stringify(buildDrillCardPayload({
        cardId: 'card-ordered-arrow-echo',
        conceptId: 'mitotic-spindle-arrow',
        sourceUrl: SOURCE_B,
      })),
    })).rejects.toThrow(/Standard #20/)

    // 2b. Single-phase conceptual teaching note does NOT false-positive!
    expect(await asA.mutation(api.learnM4MultimodalStudio.upsertMultimodalArtifact, {
      learningVoidId: seeded.learningVoidId,
      objectiveId: seeded.objIndependent,
      artifactKind: 'maintenance_drill_card',
      explanation: 'During prophase, chromatin condenses into visible sister chromatids.',
      payloadJson: JSON.stringify(buildDrillCardPayload({
        cardId: 'card-single-phase-ok',
        conceptId: 'chromatin-condensation',
        sourceUrl: SOURCE_B,
      })),
    })).toMatchObject({ ok: true })

    // 3. Post-admission read projection & rating suppression for BOTH fallback conceptId AND short-token ordered sequence!
    expect(await asA.mutation(api.learnM4MultimodalStudio.upsertMultimodalArtifact, {
      learningVoidId: seeded.learningVoidId,
      objectiveId: seeded.objIndependent,
      artifactKind: 'maintenance_drill_card',
      // conceptLabel deliberately omitted — relies on formatConceptIdAsLabel(conceptId)!
      payloadJson: JSON.stringify(buildDrillCardPayload({
        cardId: 'card-post-concept-id',
        conceptId: 'orthogonal-residual-projection',
        sourceUrl: SOURCE_B,
      })),
    })).toMatchObject({ ok: true })

    expect(await asA.mutation(api.learnM4MultimodalStudio.upsertMultimodalArtifact, {
      learningVoidId: seeded.learningVoidId,
      objectiveId: seeded.objIndependent,
      artifactKind: 'maintenance_drill_card',
      explanation: 'First glycol, then pyruvate, acetyl, and citrate complete the pathway.',
      payloadJson: JSON.stringify(buildDrillCardPayload({
        cardId: 'card-post-ordered-seq',
        conceptId: 'metabolic-pathway-check',
        sourceUrl: SOURCE_B,
      })),
    })).toMatchObject({ ok: true })

    expect(await asA.mutation(api.learnM4MultimodalStudio.upsertMultimodalArtifact, {
      learningVoidId: seeded.learningVoidId,
      objectiveId: seeded.objRetained,
      artifactKind: 'maintenance_drill_card',
      payloadJson: JSON.stringify(buildDrillCardPayload({
        cardId: 'card-clean-control',
        conceptId: 'cond-indep',
        masteryRung: 'retained',
        sourceUrl: SOURCE_B,
      })),
    })).toMatchObject({ ok: true })

    // Post-admission: store rubric criterion matching 'orthogonal-residual-projection' AND
    // short-token ordered scoring spec ['glycol', 'pyruvate', 'acetyl', 'citrate']!
    await t.run(async (ctx) => {
      await ctx.db.patch(seeded.objRetained, {
        assessmentContract: {
          version: 'learn-v2.assessment.v1',
          kind: 'machine_checkable',
          responseFormat: 'short_text',
          instructions: 'Verify least-squares residual geometry.',
          passingScorePercent: 80,
          criteria: [{ key: 'ortho_proj', description: 'Orthogonal residual projection', weightPercent: 100 }],
        },
      })
      const m = await seedMeasurementStorage(ctx, USER_A.tokenIdentifier)
      const specTpl = (await ctx.db.get(m.rows.learnMeasurementScoringSpecs))!
      const { _id: _sId, _creationTime: _sCt, ...specRest } = specTpl
      await ctx.db.insert('learnMeasurementScoringSpecs', {
        ...specRest,
        learningVoidId: seeded.learningVoidId,
        blueprintRevisionId: seeded.blueprintRevisionId,
        objectiveId: seeded.objRetained,
        evidenceStatus: 'available',
        payload: {
          kind: 'ordered',
          expected: ['glycol', 'pyruvate', 'acetyl', 'citrate'],
          normalizationVersion: 'normalize.v1',
        },
        referenceSolution: 'Metabolic intermediate order.',
      })
    })

    const stateAfter = await asA.query(api.learnM4MultimodalStudio.getMultimodalStudioState, {
      learningVoidId: seeded.learningVoidId,
    })
    expect(stateAfter!.maintenanceDrillQueue.selectedCards.map(c => c.cardId).sort()).toEqual([
      'card-clean-control',
      'card-single-phase-ok',
    ])
    const serialized = JSON.stringify(stateAfter)
    expect(serialized).not.toContain('orthogonal-residual-projection')
    expect(serialized).not.toContain('card-post-concept-id')
    expect(serialized).not.toContain('card-post-ordered-seq')
    expect(serialized).not.toContain('pyruvate')

    // Rating either post-admission echoing drill fails closed with standard20_isolation_suppressed!
    expect(await asA.mutation(api.learnM4MultimodalStudio.recordMaintenanceDrillRating, {
      learningVoidId: seeded.learningVoidId,
      blueprintRevisionId: seeded.blueprintRevisionId,
      objectiveId: seeded.objIndependent,
      cardId: 'card-post-concept-id',
      quality: 4,
    })).toMatchObject({ ok: false, reason: 'standard20_isolation_suppressed' })
    expect(await asA.mutation(api.learnM4MultimodalStudio.recordMaintenanceDrillRating, {
      learningVoidId: seeded.learningVoidId,
      blueprintRevisionId: seeded.blueprintRevisionId,
      objectiveId: seeded.objIndependent,
      cardId: 'card-post-ordered-seq',
      quality: 4,
    })).toMatchObject({ ok: false, reason: 'standard20_isolation_suppressed' })
  })

  test('F2 P1 regression: catches short-entry ordered answer sequences in sequenced prose ("First Na, then Cl") across admission, projection, and rating without false positives on non-sequenced mentions', async () => {
    m4Flags.enabled = true
    const t = convexTest(schema, modules)
    const seeded = await seedStudioOwner(t, USER_A, { planTier: 'studio' })
    const asA = t.withIdentity(USER_A)

    // 1. Seed stored ordered scoring spec with short two-letter entries: expected: ['Na', 'Cl'].
    await t.run(async (ctx) => {
      const m = await seedMeasurementStorage(ctx, USER_A.tokenIdentifier)
      const specTpl = (await ctx.db.get(m.rows.learnMeasurementScoringSpecs))!
      const { _id: _sId, _creationTime: _sCt, ...specRest } = specTpl
      await ctx.db.insert('learnMeasurementScoringSpecs', {
        ...specRest,
        learningVoidId: seeded.learningVoidId,
        blueprintRevisionId: seeded.blueprintRevisionId,
        objectiveId: seeded.objIndependent,
        evidenceStatus: 'available',
        payload: {
          kind: 'ordered',
          expected: ['Na', 'Cl'],
          normalizationVersion: 'normalize.v1',
        },
        referenceSolution: 'Ionic migration order.',
      })
    })

    // 1a. Admission MUST reject Astra's exact counterexample "First Na, then Cl" plus arrow/step/causal forms!
    for (const [cardId, prose] of [
      ['card-short-order-prose', 'First Na, then Cl'],
      ['card-short-order-lead-later', 'First Na, and only later Cl.'],
      ['card-short-order-bridge', 'In the assay, Na, then Cl enters the chamber.'],
      ['card-short-order-arrow', 'Sequence trace: Na -> Cl'],
      ['card-short-order-numbered', 'Step 1: Na, Step 2: Cl'],
      ['card-short-order-causal', 'Channel activation leads Na followed by Cl across the pore.'],
    ] as const) {
      await expect(asA.mutation(api.learnM4MultimodalStudio.upsertMultimodalArtifact, {
        learningVoidId: seeded.learningVoidId,
        objectiveId: seeded.objIndependent,
        artifactKind: 'maintenance_drill_card',
        explanation: prose,
        payloadJson: JSON.stringify(buildDrillCardPayload({
          cardId,
          conceptId: 'ionic-transport-order',
          sourceUrl: SOURCE_B,
        })),
      })).rejects.toThrow(/Standard #20/)
    }

    // 1b. Negative controls: non-sequenced prose mentioning Na and Cl separately MUST admit cleanly!
    for (const [cardId, prose] of [
      ['card-short-neg-both', 'Both Na and Cl ions regulate extracellular osmolarity in plasma.'],
      ['card-short-neg-intro', 'First, remember that Na and Cl form crystalline ionic bonds.'],
      ['card-short-neg-ratio', 'Compare the ratio of Na to Cl across extracellular compartments.'],
      ['card-short-neg-wide', 'Na is measured in millimoles per liter, whereas Cl is tracked independently in serum.'],
    ] as const) {
      expect(await asA.mutation(api.learnM4MultimodalStudio.upsertMultimodalArtifact, {
        learningVoidId: seeded.learningVoidId,
        objectiveId: seeded.objIndependent,
        artifactKind: 'maintenance_drill_card',
        explanation: prose,
        payloadJson: JSON.stringify(buildDrillCardPayload({
          cardId,
          conceptId: 'electrolyte-osmolarity',
          sourceUrl: SOURCE_B,
        })),
      })).toMatchObject({ ok: true })
    }

    // 2. Post-admission flow: admit a drill with "First K, then Br" BEFORE expected: ['K', 'Br'] exists,
    //    then store ['K', 'Br'] and verify BOTH getMultimodalStudioState projection AND
    //    recordMaintenanceDrillRating fail closed while negative controls remain active!
    expect(await asA.mutation(api.learnM4MultimodalStudio.upsertMultimodalArtifact, {
      learningVoidId: seeded.learningVoidId,
      objectiveId: seeded.objIndependent,
      artifactKind: 'maintenance_drill_card',
      explanation: 'First K, then Br',
      payloadJson: JSON.stringify(buildDrillCardPayload({
        cardId: 'card-post-short-order',
        conceptId: 'halide-migration-review',
        sourceUrl: SOURCE_B,
      })),
    })).toMatchObject({ ok: true })

    // Also test direct stored row containing "First Na, then Cl" (simulating pre-existing stored drill).
    await t.run(async (ctx) => {
      const m = await seedMeasurementStorage(ctx, USER_A.tokenIdentifier)
      const specTpl = (await ctx.db.get(m.rows.learnMeasurementScoringSpecs))!
      const { _id: _sId, _creationTime: _sCt, ...specRest } = specTpl
      await ctx.db.insert('learnMeasurementScoringSpecs', {
        ...specRest,
        learningVoidId: seeded.learningVoidId,
        blueprintRevisionId: seeded.blueprintRevisionId,
        objectiveId: seeded.objRetained,
        evidenceStatus: 'available',
        payload: {
          kind: 'ordered',
          expected: ['K', 'Br'],
          normalizationVersion: 'normalize.v1',
        },
        referenceSolution: 'Halide migration order.',
      })
      const existing = await ctx.db.query('learnM4MaintenanceDrillStates')
        .withIndex('by_userId_and_blueprintRevisionId_and_objectiveId_and_cardId', q =>
          q.eq('userId', USER_A.tokenIdentifier)
            .eq('blueprintRevisionId', seeded.blueprintRevisionId)
            .eq('objectiveId', seeded.objIndependent)
            .eq('cardId', 'card-short-neg-wide'))
        .unique()
      if (!existing) throw new Error('Expected negative control drill row')
      const { _id: _dId, _creationTime: _dCt, ...drillRest } = existing
      await ctx.db.insert('learnM4MaintenanceDrillStates', {
        ...drillRest,
        cardId: 'card-stored-na-cl-prose',
        conceptId: 'stored-na-cl-review',
        prompt: 'First Na, then Cl',
        explanation: 'First Na, then Cl',
      })
    })

    // Projection MUST suppress BOTH stored short-order prose drills while preserving all 4 negative controls!
    const projectedState = await asA.query(api.learnM4MultimodalStudio.getMultimodalStudioState, {
      learningVoidId: seeded.learningVoidId,
    })
    expect(projectedState).not.toBeNull()
    const projectedCardIds = projectedState!.maintenanceDrillQueue.selectedCards.map(c => c.cardId).sort()
    expect(projectedCardIds).toEqual([
      'card-short-neg-both',
      'card-short-neg-intro',
      'card-short-neg-ratio',
      'card-short-neg-wide',
    ])
    const serialized = JSON.stringify(projectedState)
    expect(serialized).not.toContain('card-post-short-order')
    expect(serialized).not.toContain('card-stored-na-cl-prose')
    expect(serialized).not.toContain('First Na, then Cl')
    expect(serialized).not.toContain('First K, then Br')

    // Rating MUST fail closed on BOTH stored short-order prose drills and SUCCEED on a negative control!
    expect(await asA.mutation(api.learnM4MultimodalStudio.recordMaintenanceDrillRating, {
      learningVoidId: seeded.learningVoidId,
      blueprintRevisionId: seeded.blueprintRevisionId,
      objectiveId: seeded.objIndependent,
      cardId: 'card-stored-na-cl-prose',
      quality: 4,
    })).toMatchObject({ ok: false, reason: 'standard20_isolation_suppressed' })

    expect(await asA.mutation(api.learnM4MultimodalStudio.recordMaintenanceDrillRating, {
      learningVoidId: seeded.learningVoidId,
      blueprintRevisionId: seeded.blueprintRevisionId,
      objectiveId: seeded.objIndependent,
      cardId: 'card-post-short-order',
      quality: 4,
    })).toMatchObject({ ok: false, reason: 'standard20_isolation_suppressed' })

    expect(await asA.mutation(api.learnM4MultimodalStudio.recordMaintenanceDrillRating, {
      learningVoidId: seeded.learningVoidId,
      blueprintRevisionId: seeded.blueprintRevisionId,
      objectiveId: seeded.objIndependent,
      cardId: 'card-short-neg-both',
      quality: 4,
    })).toMatchObject({ ok: true, cardId: 'card-short-neg-both' })
  })

  test('P1-D registered projection: exposes live eligibleMaintenanceDrillItems across 300s capacity rotation while stripping withdrawn cards fail-closed', async () => {
    m4Flags.enabled = true
    const t = convexTest(schema, modules)
    const seeded = await seedStudioOwner(t, USER_A, { planTier: 'studio' })
    const asA = t.withIdentity(USER_A)

    const urlA = 'https://oer.example.org/p1d/card-a'
    const urlB = 'https://oer.example.org/p1d/card-b'
    const urlC = 'https://oer.example.org/p1d/card-c'
    for (const [cardId, conceptId, dueOffset, sourceUrl] of [
      ['card-cap-a', 'cap-concept-a', -30_000, urlA],
      ['card-cap-b', 'cap-concept-b', -20_000, urlB],
      ['card-cap-c', 'cap-concept-c', -10_000, urlC],
    ] as const) {
      expect(await asA.mutation(api.learnM4MultimodalStudio.upsertMultimodalArtifact, {
        learningVoidId: seeded.learningVoidId,
        objectiveId: seeded.objIndependent,
        artifactKind: 'maintenance_drill_card',
        payloadJson: JSON.stringify({
          ...buildDrillCardPayload({ cardId, conceptId, sourceUrl }),
          estimatedSeconds: 120,
          dueAtMs: BASE_TIME + dueOffset,
        }),
      })).toMatchObject({ ok: true })
    }

    // Initial projection: 300s cap selects [A, B] (240s), excludes C for duration_cap_exceeded,
    // and exposes all 3 live eligible cards [A, B, C] in eligibleMaintenanceDrillItems!
    const beforeState = await asA.query(api.learnM4MultimodalStudio.getMultimodalStudioState, {
      learningVoidId: seeded.learningVoidId,
    })
    expect(beforeState!.maintenanceDrillItems.map(i => i.card.cardId)).toEqual(['card-cap-a', 'card-cap-b'])
    expect(beforeState!.eligibleMaintenanceDrillItems.map(i => i.card.cardId)).toEqual(['card-cap-a', 'card-cap-b', 'card-cap-c'])

    // Rate A -> SM-2 pushes A past B and C -> queue rotates to [B, C], while A remains live in eligibleMaintenanceDrillItems!
    expect(await asA.mutation(api.learnM4MultimodalStudio.recordMaintenanceDrillRating, {
      learningVoidId: seeded.learningVoidId,
      blueprintRevisionId: seeded.blueprintRevisionId,
      objectiveId: seeded.objIndependent,
      cardId: 'card-cap-a',
      quality: 4,
    })).toMatchObject({ ok: true, cardId: 'card-cap-a' })

    const afterRateState = await asA.query(api.learnM4MultimodalStudio.getMultimodalStudioState, {
      learningVoidId: seeded.learningVoidId,
    })
    expect(afterRateState!.maintenanceDrillItems.map(i => i.card.cardId)).toEqual(['card-cap-b', 'card-cap-c'])
    expect(afterRateState!.eligibleMaintenanceDrillItems.map(i => i.card.cardId)).toEqual(['card-cap-b', 'card-cap-c', 'card-cap-a'])

    // Canonically withdraw B's source -> B is IMMEDIATELY removed from BOTH maintenanceDrillItems AND eligibleMaintenanceDrillItems!
    await t.run(async (ctx) => {
      await withdrawObservedPublicAccess(ctx, { urls: [urlB], reason: 'noarchive', now: BASE_TIME + 5_000 })
    })
    const afterWithdrawState = await asA.query(api.learnM4MultimodalStudio.getMultimodalStudioState, {
      learningVoidId: seeded.learningVoidId,
    })
    expect(afterWithdrawState!.maintenanceDrillItems.map(i => i.card.cardId)).not.toContain('card-cap-b')
    expect(afterWithdrawState!.eligibleMaintenanceDrillItems.map(i => i.card.cardId)).not.toContain('card-cap-b')
    expect(afterWithdrawState!.eligibleMaintenanceDrillItems.map(i => i.card.cardId)).toEqual(['card-cap-c', 'card-cap-a'])
  })

  test('Fix Cycle 1 P2-Low regression: recordOralTeachBackFeedback returns structured standard20_isolation_suppressed refusal when stored parent prompt fails stored #20 guard while still throwing on incoming caller #20 violations', async () => {
    m4Flags.enabled = true
    const t = convexTest(schema, modules)
    const seeded = await seedStudioOwner(t, USER_A, { planTier: 'studio' })
    const asA = t.withIdentity(USER_A)

    const postAdmitPromptText = 'Explain why singular value decomposition isolates orthogonal variance axes.'
    const heldOutCallerEcho = 'Verify marginal likelihood convergence under shifting class priors.'

    // 1. Admit two clean oral teach-back prompts before held-out items are added
    expect(await asA.mutation(api.learnM4MultimodalStudio.upsertMultimodalArtifact, {
      learningVoidId: seeded.learningVoidId,
      objectiveId: seeded.objIndependent,
      artifactKind: 'oral_teach_back_prompt',
      payloadJson: JSON.stringify({
        ...buildOralPromptPayload({ promptId: 'speak-parent-suppressed', sourceUrl: SOURCE_B }),
        prompt: postAdmitPromptText,
      }),
    })).toMatchObject({ ok: true })
    expect(await asA.mutation(api.learnM4MultimodalStudio.upsertMultimodalArtifact, {
      learningVoidId: seeded.learningVoidId,
      objectiveId: seeded.objIndependent,
      artifactKind: 'oral_teach_back_prompt',
      payloadJson: JSON.stringify(buildOralPromptPayload({ promptId: 'speak-parent-clean', sourceUrl: SOURCE_B })),
    })).toMatchObject({ ok: true })

    // 2. Post-admission: store held-out measurement item matching speak-parent-suppressed AND rubric matching heldOutCallerEcho
    await t.run(async (ctx) => {
      const m = await seedMeasurementStorage(ctx, USER_A.tokenIdentifier)
      const itemTpl = (await ctx.db.get(m.rows.learnMeasurementItems))!
      const { _id: _iId, _creationTime: _iCt, ...itemRest } = itemTpl
      await ctx.db.insert('learnMeasurementItems', {
        ...itemRest,
        learningVoidId: seeded.learningVoidId,
        blueprintRevisionId: seeded.blueprintRevisionId,
        objectiveId: seeded.objIndependent,
        prompt: postAdmitPromptText,
      })
      await ctx.db.patch(seeded.objRetained, {
        assessmentContract: {
          version: 'learn-v2.assessment.v1',
          kind: 'machine_checkable',
          responseFormat: 'short_text',
          instructions: heldOutCallerEcho,
          passingScorePercent: 80,
          criteria: [{ key: 'conv_check', description: heldOutCallerEcho, weightPercent: 100 }],
        },
      })
    })

    // 3. Stored-parent suppression returns structured { ok: false, enabled: true, reason: 'standard20_isolation_suppressed' } (matching recordMaintenanceDrillRating)
    const suppressedRes = await asA.mutation(api.learnM4MultimodalStudio.recordOralTeachBackFeedback, {
      learningVoidId: seeded.learningVoidId,
      payloadJson: JSON.stringify(buildOralFeedbackPayload({
        feedbackId: 'speak-fb-parent-suppressed',
        promptId: 'speak-parent-suppressed',
        sourceUrl: SOURCE_B,
      })),
    })
    expect(suppressedRes).toEqual({
      ok: false,
      enabled: true,
      reason: 'standard20_isolation_suppressed',
    })

    // 4. Clean parent prompt + incoming caller feedback echoing stored rubric STILL throws LearnInputValidationError
    await expect(asA.mutation(api.learnM4MultimodalStudio.recordOralTeachBackFeedback, {
      learningVoidId: seeded.learningVoidId,
      payloadJson: JSON.stringify({
        ...buildOralFeedbackPayload({
          feedbackId: 'speak-fb-caller-echo',
          promptId: 'speak-parent-clean',
          sourceUrl: SOURCE_B,
        }),
        transcriptExcerpt: heldOutCallerEcho,
      }),
    })).rejects.toThrow(/Standard #20/)

    // 5. Confirm zero feedback rows were persisted
    const persistedFeedback = await t.run(async ctx =>
      (await ctx.db.query('learnM4MultimodalArtifacts').collect()).filter(r => r.artifactKind === 'oral_teach_back_feedback'),
    )
    expect(persistedFeedback).toHaveLength(0)
  })
})
