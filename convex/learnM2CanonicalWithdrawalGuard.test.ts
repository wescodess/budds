/// <reference types="vite/client" />
import { convexTest } from 'convex-test'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { api } from './_generated/api'
import schema from './schema'
import {
  canonicallyWithdrawTargetSource,
  seedCanonicalWithdrawalGraph,
} from '../tests/fixtures/learn-canonical-withdrawal-guard'

const flagState = vi.hoisted(() => ({
  m2Enabled: true,
  phaseGEnabled: false,
}))

vi.mock('../shared/learn-m2-capabilities', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../shared/learn-m2-capabilities')>()
  return {
    ...actual,
    get HAS_M2_DAILY_LOOP_CAPABILITIES() {
      return flagState.m2Enabled
    },
    get LEARN_M2_CAPABILITIES() {
      return {
        ...actual.LEARN_M2_CAPABILITIES,
        dailyLoop: flagState.m2Enabled,
        inSessionTutor: flagState.m2Enabled,
      }
    },
    get LEARN_M2_DAILY_LOOP_CAPABILITIES() {
      return {
        ...actual.LEARN_M2_DAILY_LOOP_CAPABILITIES,
        dailyLoop: flagState.m2Enabled,
        inSessionTutor: flagState.m2Enabled,
      }
    },
  }
})

vi.mock('../shared/learn-phase-g-capabilities', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../shared/learn-phase-g-capabilities')>()
  return {
    ...actual,
    get HAS_PHASE_G_CAPABILITIES() {
      return flagState.phaseGEnabled
    },
    get LEARN_PHASE_G_CAPABILITIES() {
      return Object.fromEntries(
        Object.keys(actual.LEARN_PHASE_G_CAPABILITIES).map(key => [key, flagState.phaseGEnabled]),
      )
    },
  }
})

const modules = import.meta.glob(['./**/*.ts', '!./**/*.test.ts'])
const BASE_TIME = Date.UTC(2026, 11, 14, 10, 0, 0)

const OWNER = {
  tokenIdentifier: 'https://guard-b.example.com|withdrawal_owner',
  name: 'Canonical Withdrawal Owner',
  email: 'withdrawal-owner@example.com',
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(BASE_TIME)
  flagState.m2Enabled = true
  flagState.phaseGEnabled = false
  vi.stubEnv('LEARN_V2_ENABLED', 'true')
})

afterEach(() => {
  flagState.m2Enabled = true
  flagState.phaseGEnabled = false
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

describe('Guard (b) — Shared Canonical-Withdrawal Fixture Across Registered M2 Consumers & Exports (Phase G OFF)', () => {
  test('unmarked legacy public web snapshot with Phase G OFF: learnM2Tutor fails closed across direct snapshots, learnSourceExcerpts, learnClaimSupports, and learnResponseEvidenceLinks', async () => {
    const t = convexTest(schema, modules)
    const fixture = await seedCanonicalWithdrawalGraph(t, {
      owner: OWNER,
      now: BASE_TIME,
      webSourceMode: 'unmarked_legacy',
      liveWebUrl: 'https://openstax.example.org/guard-b/live-control-1',
      targetWebUrl: 'https://oer.example.org/guard-b/unmarked-legacy-target-1',
      attachTargetToObjectiveSources: true,
      attachTargetToClaimSupports: true,
      attachTargetToSubmissionEvidenceLink: true,
      seedVerifiedMasteryForTranscript: 'none',
    })

    // Confirm fixture snapshot truly has ZERO stored Phase G provenance markers.
    const rawTargetSnap = await t.run(ctx => ctx.db.get(fixture.targetWebSnapshotId))
    expect(rawTargetSnap?.publicAccess).toBeUndefined()
    expect(rawTargetSnap?.publicRightsKey).toBeUndefined()
    expect(rawTargetSnap?.rightsStatus).toBe('permitted')

    const asOwner = t.withIdentity(OWNER)

    // 1. LIVE baseline: getSessionTutorContext surfaces both live & target web sources, excerpts, and claim-supported highlights.
    const liveCtx = await asOwner.query(api.learnM2Tutor.getSessionTutorContext, {
      studySessionId: fixture.studySessionId,
      submissionId: fixture.submissionId!,
      includeGroundingExcerpts: true,
    })
    expect(liveCtx.enabled).toBe(true)
    if (!liveCtx.enabled) return
    expect(liveCtx.pinnedSourceSnapshotIds).toContain(fixture.liveWebSnapshotId)
    expect(liveCtx.pinnedSourceSnapshotIds).toContain(fixture.targetWebSnapshotId)
    expect(liveCtx.omittedWithdrawnSourceCount).toBe(0)
    expect(liveCtx.submissionEvidenceWithdrawn).toBe(false)
    expect(liveCtx.safeLessonHighlights).toContain(fixture.safeHighlightText)
    expect(JSON.stringify(liveCtx.pinnedSources)).toContain(fixture.targetWebExcerptText)
    expect(JSON.stringify(liveCtx.pinnedSources)).toContain(fixture.liveWebExcerptText)

    // LIVE baseline: recordTutorInteraction accepts pinning & citing the target unmarked legacy web source.
    const liveTurn = await asOwner.mutation(api.learnM2Tutor.recordTutorInteraction, {
      studySessionId: fixture.studySessionId,
      action: 'explain_simpler',
      provenanceTier: 'T0',
      tutorResponse: 'LIVE_GROUNDED_TUTOR_REPLY: Isothermal work integrates P dV.',
      pinnedSourceSnapshotIds: [fixture.targetWebSnapshotId],
      citedSourceSnapshotIds: [fixture.targetWebSnapshotId],
      submissionId: fixture.submissionId!,
    })
    expect(liveTurn.enabled).toBe(true)

    // 2. CANONICAL WITHDRAWAL (Phase G stays OFF; cached snapshot rightsStatus stays 'permitted').
    await canonicallyWithdrawTargetSource(t, fixture, { reason: 'robots_denied' })

    // 3. WITHDRAWN assertions on getSessionTutorContext:
    //    - target snapshot & excerpt omitted, live control web snapshot retained
    //    - claim-supported safeLessonHighlights suppressed to []
    //    - submissionEvidenceWithdrawn === true
    //    - historical turn citing withdrawn source redacted
    const withdrawnCtx = await asOwner.query(api.learnM2Tutor.getSessionTutorContext, {
      studySessionId: fixture.studySessionId,
      submissionId: fixture.submissionId!,
      includeGroundingExcerpts: true,
    })
    expect(withdrawnCtx.enabled).toBe(true)
    if (!withdrawnCtx.enabled) return
    expect(withdrawnCtx.pinnedSourceSnapshotIds).not.toContain(fixture.targetWebSnapshotId)
    expect(withdrawnCtx.pinnedSourceSnapshotIds).toContain(fixture.liveWebSnapshotId)
    expect(withdrawnCtx.pinnedSourceSnapshotIds).toContain(fixture.folderSnapshotId)
    expect(withdrawnCtx.omittedWithdrawnSourceCount).toBeGreaterThanOrEqual(1)
    expect(withdrawnCtx.submissionEvidenceWithdrawn).toBe(true)
    expect(withdrawnCtx.safeLessonHighlights).toEqual([])
    expect(JSON.stringify(withdrawnCtx.pinnedSources)).not.toContain(fixture.targetWebExcerptText)
    expect(JSON.stringify(withdrawnCtx.pinnedSources)).toContain(fixture.liveWebExcerptText)
    expect(withdrawnCtx.recentTurns[0]?.sourceWithdrawnRedacted).toBe(true)
    expect(withdrawnCtx.recentTurns[0]?.tutorResponse).toBe('[Redacted: source withdrawn]')
    expect(withdrawnCtx.recentTurns[0]?.citedSourceSnapshotIds).toEqual([])
    expect(JSON.stringify(withdrawnCtx)).not.toContain('LIVE_GROUNDED_TUTOR_REPLY')

    // 4. WITHDRAWN assertions on recordTutorInteraction:
    //    - Rejects direct pinning of withdrawn unmarked legacy snapshot
    //    - Rejects even clean folder pin when submission-linked learnResponseEvidenceLinks points to withdrawn snapshot
    const turnsBeforeBlockedWrites = await t.run(ctx =>
      ctx.db.query('learnSessionTutorTurns').withIndex('by_userId', q => q.eq('userId', OWNER.tokenIdentifier)).collect(),
    )
    expect(turnsBeforeBlockedWrites).toHaveLength(1)

    await expect(asOwner.mutation(api.learnM2Tutor.recordTutorInteraction, {
      studySessionId: fixture.studySessionId,
      action: 'explain_simpler',
      provenanceTier: 'T0',
      tutorResponse: 'Blocked direct citation of withdrawn unmarked legacy web source.',
      pinnedSourceSnapshotIds: [fixture.targetWebSnapshotId],
    })).rejects.toThrow(/withdrawn or unavailable/i)

    await expect(asOwner.mutation(api.learnM2Tutor.recordTutorInteraction, {
      studySessionId: fixture.studySessionId,
      action: 'explain_simpler',
      provenanceTier: 'T0',
      tutorResponse: 'Blocked clean-folder write under withdrawn submission evidence link.',
      pinnedSourceSnapshotIds: [fixture.folderSnapshotId],
      submissionId: fixture.submissionId!,
    })).rejects.toThrow(/Submission-linked source evidence has been withdrawn/i)

    const turnsAfterBlockedWrites = await t.run(ctx =>
      ctx.db.query('learnSessionTutorTurns').withIndex('by_userId', q => q.eq('userId', OWNER.tokenIdentifier)).collect(),
    )
    expect(turnsAfterBlockedWrites).toHaveLength(1)
  })

  test('submission-linked learnResponseEvidenceLinks ONLY (unmarked legacy web source, Phase G OFF): learnM2Tutor fails closed without direct objective or claim links', async () => {
    const t = convexTest(schema, modules)
    const fixture = await seedCanonicalWithdrawalGraph(t, {
      owner: OWNER,
      now: BASE_TIME,
      webSourceMode: 'unmarked_legacy',
      liveWebUrl: 'https://openstax.example.org/guard-b/live-control-2',
      targetWebUrl: 'https://oer.example.org/guard-b/submission-only-target-2',
      attachTargetToObjectiveSources: false,
      attachTargetToClaimSupports: false,
      attachTargetToSubmissionEvidenceLink: true,
      seedVerifiedMasteryForTranscript: 'none',
    })

    const asOwner = t.withIdentity(OWNER)

    const liveCtx = await asOwner.query(api.learnM2Tutor.getSessionTutorContext, {
      studySessionId: fixture.studySessionId,
      submissionId: fixture.submissionId!,
    })
    expect(liveCtx.enabled && liveCtx.submissionEvidenceWithdrawn).toBe(false)

    await canonicallyWithdrawTargetSource(t, fixture, { reason: 'noarchive' })

    const withdrawnCtx = await asOwner.query(api.learnM2Tutor.getSessionTutorContext, {
      studySessionId: fixture.studySessionId,
      submissionId: fixture.submissionId!,
    })
    expect(withdrawnCtx.enabled && withdrawnCtx.submissionEvidenceWithdrawn).toBe(true)

    await expect(asOwner.mutation(api.learnM2Tutor.recordTutorInteraction, {
      studySessionId: fixture.studySessionId,
      action: 'go_deeper',
      provenanceTier: 'T0',
      tutorResponse: 'Blocked by submission-only withdrawn web evidence.',
      pinnedSourceSnapshotIds: [fixture.folderSnapshotId],
      submissionId: fixture.submissionId!,
    })).rejects.toThrow(/Submission-linked source evidence has been withdrawn/i)
  })

  test('learnM2Exports.exportVerifiedAcademicTranscript fails closed across ladder dependencies, objective sources, and submission-only learnResponseEvidenceLinks with Phase G OFF', async () => {
    // 1. Mastery Ladder + ladder dependency + objective sources + submission evidence links (committed Phase G provenance, Phase G OFF).
    const t1 = convexTest(schema, modules)
    const ladderFixture = await seedCanonicalWithdrawalGraph(t1, {
      owner: OWNER,
      now: BASE_TIME,
      webSourceMode: 'committed_phase_g',
      liveWebUrl: 'https://openstax.example.org/guard-b/live-export-1',
      targetWebUrl: 'https://oer.example.org/guard-b/withdrawable-export-ladder',
      attachTargetToObjectiveSources: true,
      attachTargetToClaimSupports: true,
      attachTargetToSubmissionEvidenceLink: true,
      seedVerifiedMasteryForTranscript: 'ladder',
    })
    const asOwner1 = t1.withIdentity(OWNER)

    const liveLadderTranscript = await asOwner1.query(api.learnM2Exports.exportVerifiedAcademicTranscript, {
      learningVoidId: ladderFixture.learningVoidId,
    })
    expect(liveLadderTranscript.transcript.summary.totalVerifiedCapabilities).toBe(1)
    expect(liveLadderTranscript.markdown).toContain('First Law of Thermodynamics')

    await canonicallyWithdrawTargetSource(t1, ladderFixture, { reason: 'robots_denied' })

    const withdrawnLadderTranscript = await asOwner1.query(api.learnM2Exports.exportVerifiedAcademicTranscript, {
      learningVoidId: ladderFixture.learningVoidId,
    })
    expect(withdrawnLadderTranscript.transcript.summary.totalVerifiedCapabilities).toBe(0)
    expect(withdrawnLadderTranscript.transcript.subjects).toEqual([])
    expect(withdrawnLadderTranscript.markdown).not.toContain('First Law of Thermodynamics')

    // 2. v1 Mastery Record + submission-only learnResponseEvidenceLinks (ZERO legacy sourceSnapshotIdsJson, Phase G OFF).
    const t2 = convexTest(schema, modules)
    const v1SubFixture = await seedCanonicalWithdrawalGraph(t2, {
      owner: OWNER,
      now: BASE_TIME,
      webSourceMode: 'committed_phase_g',
      liveWebUrl: 'https://openstax.example.org/guard-b/live-export-2',
      targetWebUrl: 'https://oer.example.org/guard-b/withdrawable-export-v1-sub',
      attachTargetToObjectiveSources: false,
      attachTargetToClaimSupports: false,
      attachTargetToSubmissionEvidenceLink: true,
      seedVerifiedMasteryForTranscript: 'v1_mastery',
    })
    const asOwner2 = t2.withIdentity(OWNER)

    const liveV1Transcript = await asOwner2.query(api.learnM2Exports.exportVerifiedAcademicTranscript, {
      learningVoidId: v1SubFixture.learningVoidId,
    })
    expect(liveV1Transcript.transcript.summary.totalVerifiedCapabilities).toBe(1)

    await canonicallyWithdrawTargetSource(t2, v1SubFixture, { reason: 'noarchive' })

    const withdrawnV1Transcript = await asOwner2.query(api.learnM2Exports.exportVerifiedAcademicTranscript, {
      learningVoidId: v1SubFixture.learningVoidId,
    })
    expect(withdrawnV1Transcript.transcript.summary.totalVerifiedCapabilities).toBe(0)
    expect(withdrawnV1Transcript.transcript.subjects).toEqual([])

    // 3. Unmarked legacy web snapshot on audit-pending void with Phase G OFF.
    const t3 = convexTest(schema, modules)
    const legacyAuditFixture = await seedCanonicalWithdrawalGraph(t3, {
      owner: OWNER,
      now: BASE_TIME,
      webSourceMode: 'unmarked_legacy',
      liveWebUrl: 'https://openstax.example.org/guard-b/live-export-3',
      targetWebUrl: 'https://oer.example.org/guard-b/withdrawable-export-legacy-audit',
      attachTargetToObjectiveSources: true,
      attachTargetToClaimSupports: false,
      attachTargetToSubmissionEvidenceLink: true,
      seedVerifiedMasteryForTranscript: 'ladder',
      phaseGDownstreamAuditPending: true,
    })
    const asOwner3 = t3.withIdentity(OWNER)

    const liveLegacyTranscript = await asOwner3.query(api.learnM2Exports.exportVerifiedAcademicTranscript, {
      learningVoidId: legacyAuditFixture.learningVoidId,
    })
    expect(liveLegacyTranscript.transcript.summary.totalVerifiedCapabilities).toBe(1)

    await canonicallyWithdrawTargetSource(t3, legacyAuditFixture, { reason: 'robots_denied' })

    const withdrawnLegacyTranscript = await asOwner3.query(api.learnM2Exports.exportVerifiedAcademicTranscript, {
      learningVoidId: legacyAuditFixture.learningVoidId,
    })
    expect(withdrawnLegacyTranscript.transcript.summary.totalVerifiedCapabilities).toBe(0)
    expect(withdrawnLegacyTranscript.transcript.subjects).toEqual([])
  })

  test('learnM2Exports.exportStudyScheduleIcs emits schedule-only metadata and never leaks live or withdrawn web URLs or excerpts', async () => {
    const t = convexTest(schema, modules)
    const fixture = await seedCanonicalWithdrawalGraph(t, {
      owner: OWNER,
      now: BASE_TIME,
      webSourceMode: 'unmarked_legacy',
      liveWebUrl: 'https://openstax.example.org/guard-b/ics-live-url',
      targetWebUrl: 'https://oer.example.org/guard-b/ics-withdrawable-url',
      seedVerifiedMasteryForTranscript: 'none',
    })
    const asOwner = t.withIdentity(OWNER)

    const liveIcs = await asOwner.query(api.learnM2Exports.exportStudyScheduleIcs, {
      learningVoidId: fixture.learningVoidId,
    })
    expect(liveIcs.eventCount).toBe(1)
    expect(liveIcs.icsContent).not.toContain(fixture.liveWebUrl)
    expect(liveIcs.icsContent).not.toContain(fixture.targetWebUrl)
    expect(liveIcs.icsContent).not.toContain(fixture.liveWebExcerptText)
    expect(liveIcs.icsContent).not.toContain(fixture.targetWebExcerptText)

    await canonicallyWithdrawTargetSource(t, fixture, { reason: 'robots_denied' })

    const withdrawnIcs = await asOwner.query(api.learnM2Exports.exportStudyScheduleIcs, {
      learningVoidId: fixture.learningVoidId,
    })
    expect(withdrawnIcs.eventCount).toBe(1)
    expect(withdrawnIcs.icsContent).not.toContain(fixture.targetWebUrl)
    expect(withdrawnIcs.icsContent).not.toContain(fixture.targetWebExcerptText)
    expect(withdrawnIcs.icsContent).not.toContain(fixture.safeHighlightText)
  })
})
