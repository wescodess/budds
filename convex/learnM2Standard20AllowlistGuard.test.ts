/// <reference types="vite/client" />
import { convexTest } from 'convex-test'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { api } from './_generated/api'
import schema from './schema'
import {
  assertSerializedLearnStandard20Clean,
  createLearnStandard20Canaries,
  findLearnStandard20Violations,
  LEARN_STANDARD_20_GUARD_FORBIDDEN_KEYS,
  seedLearnStandard20CanaryGraph,
} from '../tests/fixtures/learn-standard-20-allowlist'

const m2Flags = vi.hoisted(() => ({ enabled: true }))

vi.mock('../shared/learn-m2-capabilities', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../shared/learn-m2-capabilities')>()
  return {
    ...actual,
    get HAS_M2_DAILY_LOOP_CAPABILITIES() {
      return m2Flags.enabled
    },
    get LEARN_M2_CAPABILITIES() {
      return {
        ...actual.LEARN_M2_CAPABILITIES,
        dailyLoop: m2Flags.enabled,
        inSessionTutor: m2Flags.enabled,
      }
    },
    get LEARN_M2_DAILY_LOOP_CAPABILITIES() {
      return {
        ...actual.LEARN_M2_DAILY_LOOP_CAPABILITIES,
        dailyLoop: m2Flags.enabled,
        inSessionTutor: m2Flags.enabled,
      }
    },
  }
})

const modules = import.meta.glob(['./**/*.ts', '!./**/*.test.ts'])
const BASE_TIME = Date.UTC(2026, 11, 14, 10, 0, 0)

const OWNER = {
  tokenIdentifier: 'https://guard-c.example.com|std20_owner',
  name: 'Standard 20 Guard Owner',
  email: 'std20@example.com',
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(BASE_TIME)
  m2Flags.enabled = true
  vi.stubEnv('LEARN_V2_ENABLED', 'true')
})

afterEach(() => {
  m2Flags.enabled = true
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

describe('Guard (c) — Serialized Learn Standard #20 Rubric / Held-Out Field Allowlist Guard', () => {
  test('allowlist helper catches every required #20 forbidden key, nested array/object leak, JSON-encoded key, and case-folded canary string', () => {
    const requiredForbiddenKeys = [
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
    ] as const

    for (const key of requiredForbiddenKeys) {
      expect(LEARN_STANDARD_20_GUARD_FORBIDDEN_KEYS.has(key), `missing forbidden key ${key}`).toBe(true)
      const violations = findLearnStandard20Violations(
        { nested: [{ [key]: 'safe-value' }] },
        { surface: 'self-test', canaries: {} },
      )
      expect(violations, `expected violation for key ${key}`).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ kind: 'forbidden_key', path: `$.nested[0].${key}` }),
        ]),
      )
    }

    const canaries = createLearnStandard20Canaries('SELFTEST')
    expect(() => assertSerializedLearnStandard20Clean(
      { deep: { items: [{ text: `prefix ${canaries.rubricSnapshotAnswerKey.toLowerCase()} suffix` }] } },
      { surface: 'self-test', canaries },
    )).toThrow(/Leaked Learn Standard #20 canary "rubricSnapshotAnswerKey"/u)

    expect(() => assertSerializedLearnStandard20Clean(
      { serializedBlob: JSON.stringify({ nested: { gradingCriteria: 'must mention inversion' } }) },
      { surface: 'self-test-json', canaries },
    )).toThrow(/Forbidden Learn Standard #20 key "gradingCriteria"/u)
  })

  test('every learner-visible learnM2DailyLoop DTO (all 14 endpoints) serializes with zero #20 forbidden keys and zero canary leaks', async () => {
    const t = convexTest(schema, modules)
    const graph = await seedLearnStandard20CanaryGraph(t, OWNER, { now: BASE_TIME, canaryTag: 'M2LOOP' })
    const asOwner = t.withIdentity(OWNER)
    const check = (surface: string, dto: unknown) =>
      assertSerializedLearnStandard20Clean(dto, { surface, canaries: graph.canaries })

    const saved = await asOwner.mutation(api.learnM2DailyLoop.saveSessionWorkingState, {
      studySessionId: graph.activeSessionId,
      phase: 'orient',
      draftText: 'Backside nucleophilic attack inverts stereochemistry.',
      draftRevision: 1,
      activeStudySeconds: 180,
      hintTierUsed: 0,
      assistedHelpUsed: false,
      timerState: 'running',
    })
    expect(saved.enabled).toBe(true)
    check('learnM2DailyLoop.saveSessionWorkingState', saved)

    const fetchedWorking = await asOwner.query(api.learnM2DailyLoop.getSessionWorkingState, {
      studySessionId: graph.activeSessionId,
    })
    expect(fetchedWorking.enabled).toBe(true)
    check('learnM2DailyLoop.getSessionWorkingState', fetchedWorking)

    const partial = await asOwner.mutation(api.learnM2DailyLoop.endSessionPartially, {
      studySessionId: graph.activeSessionId,
      draftRevision: 2,
      activeStudySeconds: 240,
    })
    expect(partial.enabled).toBe(true)
    check('learnM2DailyLoop.endSessionPartially', partial)

    const budgetUpsert = await asOwner.mutation(api.learnM2DailyLoop.upsertLearnerWeeklyBudget, {
      timezone: 'UTC',
      weeklyMinutesCap: 240,
      dailyWindows: [
        { weekday: 1, start: '18:00', end: '19:30' },
        { weekday: 2, start: '18:00', end: '19:30' },
        { weekday: 3, start: '18:00', end: '19:30' },
      ],
    })
    expect(budgetUpsert.enabled).toBe(true)
    check('learnM2DailyLoop.upsertLearnerWeeklyBudget', budgetUpsert)

    const budgetRead = await asOwner.query(api.learnM2DailyLoop.getLearnerWeeklyBudget, {})
    expect(budgetRead.enabled).toBe(true)
    check('learnM2DailyLoop.getLearnerWeeklyBudget', budgetRead)

    const portfolioUpsert = await asOwner.mutation(api.learnM2DailyLoop.upsertSubjectPortfolioSettings, {
      learningVoidId: graph.learningVoidId,
      lifecycle: 'active',
      priority: 'high',
      targetWeeklyMinutes: 120,
    })
    expect(portfolioUpsert.enabled).toBe(true)
    check('learnM2DailyLoop.upsertSubjectPortfolioSettings', portfolioUpsert)

    const portfolioList = await asOwner.query(api.learnM2DailyLoop.listSubjectPortfolio, {
      nowUtcMs: BASE_TIME,
    })
    expect(portfolioList.enabled).toBe(true)
    check('learnM2DailyLoop.listSubjectPortfolio', portfolioList)

    const timetable = await asOwner.query(api.learnM2DailyLoop.computeCrossSubjectTimetable, {
      nowUtcMs: BASE_TIME,
      horizonDays: 7,
    })
    expect(timetable.enabled).toBe(true)
    check('learnM2DailyLoop.computeCrossSubjectTimetable', timetable)

    const feasibility = await asOwner.query(api.learnM2DailyLoop.previewSubjectFeasibility, {
      learningVoidId: graph.learningVoidId,
      lifecycle: 'active',
      priority: 'high',
      requestedWeeklyMinutes: 90,
    })
    expect(feasibility.enabled).toBe(true)
    check('learnM2DailyLoop.previewSubjectFeasibility', feasibility)

    const energy = await asOwner.mutation(api.learnM2DailyLoop.selectDailyEnergyMode, {
      mode: 'standard_25',
      nowUtcMs: BASE_TIME,
    })
    expect(energy.enabled).toBe(true)
    check('learnM2DailyLoop.selectDailyEnergyMode', energy)

    const reflow = await asOwner.mutation(api.learnM2DailyLoop.reflowCrossSubjectMissedSessions, {
      nowUtcMs: BASE_TIME,
      horizonDays: 7,
      apply: true,
    })
    expect(reflow.enabled).toBe(true)
    check('learnM2DailyLoop.reflowCrossSubjectMissedSessions', reflow)

    const misconceptionUpdate = await asOwner.mutation(api.learnM2DailyLoop.updateMisconceptionStatus, {
      tag: 'sn1-vs-sn2-solvent-effect',
      objectiveId: graph.objectiveId,
      status: 'improving',
      learnerNote: 'Polar aprotic solvents favor SN2.',
    })
    expect(misconceptionUpdate.enabled).toBe(true)
    check('learnM2DailyLoop.updateMisconceptionStatus', misconceptionUpdate)

    const misconceptionRegister = await asOwner.query(api.learnM2DailyLoop.getMisconceptionRegister, {
      learningVoidId: graph.learningVoidId,
    })
    expect(misconceptionRegister.enabled).toBe(true)
    if (misconceptionRegister.enabled) {
      expect(misconceptionRegister.items.length).toBeGreaterThanOrEqual(1)
    }
    check('learnM2DailyLoop.getMisconceptionRegister', misconceptionRegister)

    const weeklySummary = await asOwner.query(api.learnM2DailyLoop.getWeeklyReviewSummary, {
      nowUtcMs: BASE_TIME,
    })
    expect(weeklySummary.enabled).toBe(true)
    check('learnM2DailyLoop.getWeeklyReviewSummary', weeklySummary)
  })

  test('every learner-visible learnM2Exports DTO (ICS & Verified Academic Transcript) serializes with zero #20 forbidden keys and zero canary leaks', async () => {
    const t = convexTest(schema, modules)
    const graph = await seedLearnStandard20CanaryGraph(t, OWNER, { now: BASE_TIME, canaryTag: 'M2EXPORT' })
    const asOwner = t.withIdentity(OWNER)

    const icsExport = await asOwner.query(api.learnM2Exports.exportStudyScheduleIcs, {
      learningVoidId: graph.learningVoidId,
    })
    expect(icsExport.eventCount).toBe(1)
    assertSerializedLearnStandard20Clean(icsExport, {
      surface: 'learnM2Exports.exportStudyScheduleIcs',
      canaries: graph.canaries,
    })

    const transcriptExport = await asOwner.query(api.learnM2Exports.exportVerifiedAcademicTranscript, {
      learningVoidId: graph.learningVoidId,
    })
    expect(transcriptExport.transcript.summary.totalVerifiedCapabilities).toBe(1)
    expect(transcriptExport.markdown).toContain('SN2 Backside Attack and Inversion')
    expect(transcriptExport.printableHtml).toContain('SN2 Backside Attack and Inversion')
    assertSerializedLearnStandard20Clean(transcriptExport, {
      surface: 'learnM2Exports.exportVerifiedAcademicTranscript',
      canaries: graph.canaries,
    })
  })

  test('every learner-visible learnM2Tutor DTO (context, progressive hint, Mermaid diagram, revise checkpoints, fresh problem) serializes with zero #20 forbidden keys and zero canary leaks', async () => {
    const t = convexTest(schema, modules)
    const graph = await seedLearnStandard20CanaryGraph(t, OWNER, { now: BASE_TIME, canaryTag: 'M2TUTOR' })
    const asOwner = t.withIdentity(OWNER)
    const check = (surface: string, dto: unknown) =>
      assertSerializedLearnStandard20Clean(dto, { surface, canaries: graph.canaries })

    // 1. Initial context with grounding excerpts and safeLessonHighlights enabled.
    const ctxBefore = await asOwner.query(api.learnM2Tutor.getSessionTutorContext, {
      studySessionId: graph.activeSessionId,
      includeGroundingExcerpts: true,
    })
    expect(ctxBefore.enabled).toBe(true)
    if (ctxBefore.enabled) {
      expect(ctxBefore.safeLessonHighlights).toContain(
        'Concerted backside attack produces Walden inversion at a stereocenter.',
      )
    }
    check('learnM2Tutor.getSessionTutorContext(initial)', ctxBefore)

    // 2. Progressive hint H1.
    const hint1 = await asOwner.mutation(api.learnM2Tutor.recordTutorInteraction, {
      studySessionId: graph.activeSessionId,
      action: 'progressive_hint',
      requestedHintTier: 1,
      provenanceTier: 'T0',
      tutorResponse: 'Which direction does the nucleophile approach relative to the leaving group?',
      pinnedSourceSnapshotIds: [graph.folderSnapshotId],
      citedSourceSnapshotIds: [graph.folderSnapshotId],
    })
    expect(hint1.enabled).toBe(true)
    check('learnM2Tutor.recordTutorInteraction(progressive_hint)', hint1)

    // 3. Mermaid diagram turn.
    const diagram = await asOwner.mutation(api.learnM2Tutor.recordTutorInteraction, {
      studySessionId: graph.activeSessionId,
      action: 'show_diagram',
      provenanceTier: 'T0',
      tutorResponse: 'Review the single-step transition state flow.',
      mermaidSource: 'flowchart LR\n  A[Nucleophile] --> B[Backside Attack]\n  B --> C[Inverted Product]',
      mermaidDescription: 'Nucleophile approaches opposite the leaving group in one concerted step.',
      pinnedSourceSnapshotIds: [graph.folderSnapshotId],
      citedSourceSnapshotIds: [graph.folderSnapshotId],
    })
    expect(diagram.enabled).toBe(true)
    check('learnM2Tutor.recordTutorInteraction(show_diagram)', diagram)

    // 4. Revise-before-answer with revision checkpoints.
    const revise = await asOwner.mutation(api.learnM2Tutor.recordTutorInteraction, {
      studySessionId: graph.activeSessionId,
      action: 'revise_before_answer',
      learnerPrompt: 'The leaving group departs simultaneously as the nucleophile forms the new bond.',
      provenanceTier: 'T0',
      tutorResponse: 'Clarify what happens to the three non-reacting substituents during the transition state.',
      revisionCheckpoints: [
        'Describe the planar trigonal-bipyramidal transition state.',
        'State how configuration flips from R to S when priorities remain unchanged.',
      ],
      pinnedSourceSnapshotIds: [graph.folderSnapshotId],
      citedSourceSnapshotIds: [graph.folderSnapshotId],
    })
    expect(revise.enabled).toBe(true)
    check('learnM2Tutor.recordTutorInteraction(revise_before_answer)', revise)

    // 5. Fresh independent problem reset.
    const fresh = await asOwner.mutation(api.learnM2Tutor.requestFreshIndependentProblem, {
      studySessionId: graph.activeSessionId,
      pinnedSourceSnapshotIds: [graph.folderSnapshotId],
    })
    expect(fresh.enabled).toBe(true)
    check('learnM2Tutor.requestFreshIndependentProblem', fresh)

    // 6. Post-turn context with populated recentTurns history.
    const ctxAfter = await asOwner.query(api.learnM2Tutor.getSessionTutorContext, {
      studySessionId: graph.activeSessionId,
      includeGroundingExcerpts: true,
    })
    expect(ctxAfter.enabled).toBe(true)
    if (ctxAfter.enabled) {
      expect(ctxAfter.recentTurns.length).toBeGreaterThanOrEqual(4)
    }
    check('learnM2Tutor.getSessionTutorContext(post-turns)', ctxAfter)

    // 7. Active server enforcement blocks canary leakage across primary AND secondary text fields.
    await expect(asOwner.mutation(api.learnM2Tutor.recordTutorInteraction, {
      studySessionId: graph.activeSessionId,
      action: 'explain_simpler',
      provenanceTier: 'T0',
      tutorResponse: `Hint quoting ${graph.canaries.contractInstructions}`,
      pinnedSourceSnapshotIds: [graph.folderSnapshotId],
    })).rejects.toThrow(/Learn Standard #20/i)

    await expect(asOwner.mutation(api.learnM2Tutor.recordTutorInteraction, {
      studySessionId: graph.activeSessionId,
      action: 'show_diagram',
      provenanceTier: 'T0',
      tutorResponse: 'Safe prose reply.',
      mermaidSource: 'flowchart LR\n  A[Start] --> B[End]',
      mermaidDescription: `Diagram echoing ${graph.canaries.heldOutIndependentPrompt}`,
      pinnedSourceSnapshotIds: [graph.folderSnapshotId],
    })).rejects.toThrow(/Learn Standard #20/i)
  })
})
