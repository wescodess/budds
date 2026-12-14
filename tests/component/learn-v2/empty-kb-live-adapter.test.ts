import { describe, expect, expectTypeOf, it } from 'vitest'
import type {
  PhaseGClientDiscoveryCandidate,
  PhaseGClientDiscoveryResult,
} from '~~/convex/learnPhaseGDiscoveryAction'
import {
  buildT2OrientationBlock,
  validateT2TeachingBlock,
} from '~~/shared/learn-phase-g-discovery'
import {
  buildExecutedDiscoveryLanes,
  buildInFlightDiscoveryLanes,
  classifyDiscoveryOutcome,
  isCommittedDiscoveryCandidate,
  isEmptyKbAccessWithdrawnError,
  normalizeT2OrientationBlock,
  projectDiscoveryCandidatesToLiveSources,
  projectLiveWorkspaceToUi,
  reconcileCommittedDiscoverySources,
  type LiveClientDiscoveryCandidate,
  type LiveClientDiscoveryResult,
  type LiveFolderlessSourceProjection,
} from '~/utils/learn-empty-kb-live-adapter'
import { validateRenderableT2Block } from '~/utils/learn-empty-kb-provenance'

const INTENT = { title: 'Osmosis across membranes', familiarity: 'Heard the terms' as const, focus: 'Why water moves toward higher solute' }

function makeResult(overrides: Partial<LiveClientDiscoveryResult> = {}): LiveClientDiscoveryResult {
  return {
    ok: true,
    enabled: true,
    policyVersion: 'learn-v2.phase-g-waterfall.v1',
    coverageMet: false,
    coverageThreshold: 3,
    verifiedCoverageCount: 0,
    candidates: [],
    executedLanes: [],
    allowLabelledT2Teaching: true,
    t2FallbackNotice: null,
    t2OrientationBlock: null,
    ...overrides,
  }
}

function makeCandidate(overrides: Partial<LiveClientDiscoveryCandidate> = {}): LiveClientDiscoveryCandidate {
  return {
    id: 'cand:0123456789abcdef',
    title: 'Osmosis primer',
    url: 'https://openstax.org/osmosis',
    snippet: 'Water moves across a semipermeable membrane toward higher solute concentration.',
    provenanceTier: 'T1',
    rightsStatus: 'permitted',
    attribution: 'OpenStax',
    sourceRevision: 3,
    ...overrides,
  }
}

function makeSource(overrides: Partial<LiveFolderlessSourceProjection> = {}): LiveFolderlessSourceProjection {
  return {
    id: 'fsrc_1',
    publicSourceId: 'cand:aaaaaaaaaaaaaaaa',
    tier: 'T1',
    originalTier: 'T1',
    canUndo: false,
    title: 'Stale prior-run candidate',
    displayHost: 'example.org',
    publicLocator: 'https://example.org/stale',
    attribution: 'Example',
    rightsStatus: 'permitted',
    verifiedContentType: 'text/html',
    verifiedExcerpt: 'Stale excerpt.',
    hasEntailmentVerifiedT0Block: false,
    promotedAt: null,
    intentRevision: 1,
    revision: 2,
    ...overrides,
  }
}

describe('#846 Empty-KB live adapter contract wiring', () => {
  it('stays assignable from the committed #845 discoverSources client contract', () => {
    expectTypeOf<PhaseGClientDiscoveryResult>().toMatchTypeOf<LiveClientDiscoveryResult>()
    expectTypeOf<PhaseGClientDiscoveryCandidate>().toMatchTypeOf<LiveClientDiscoveryCandidate>()
  })

  it('classifies withdrawn access from enabled:false, phase_g_disabled, and pilot/Learn V2/account refusals', () => {
    expect(classifyDiscoveryOutcome(makeResult({ enabled: false, ok: false }))).toMatchObject({ accessWithdrawn: true, nextStage: 'empty', recoveryScenario: null })
    expect(classifyDiscoveryOutcome(makeResult({ ok: false, reason: 'phase_g_disabled' }))).toMatchObject({ accessWithdrawn: true })
    // Never presented as budget exhaustion.
    expect(classifyDiscoveryOutcome(makeResult({ enabled: false })).recoveryScenario).not.toBe('budget')

    const pilotRefusal = Object.assign(new Error('[CONVEX Q(learnPhaseGEmptyKb:getFolderlessVoidWorkspace)] Server Error'), {
      data: { code: 'pilot_space_generation_off' },
    })
    expect(isEmptyKbAccessWithdrawnError(pilotRefusal)).toBe(true)
    expect(isEmptyKbAccessWithdrawnError(new Error('Learn V2 access denied'))).toBe(true)
    expect(isEmptyKbAccessWithdrawnError(new Error('Account deletion is in progress'))).toBe(true)
    expect(isEmptyKbAccessWithdrawnError(new Error('Unauthorized'))).toBe(true)
    expect(isEmptyKbAccessWithdrawnError(new Error('Network request failed'))).toBe(false)
    expect(isEmptyKbAccessWithdrawnError(new Error('Folderless Void not found'))).toBe(false)
    expect(classifyDiscoveryOutcome(null, pilotRefusal)).toMatchObject({ accessWithdrawn: true })
  })

  it('maps distinct backend reasons without mislabelling timeouts or exhaustion as budget', () => {
    expect(classifyDiscoveryOutcome(makeResult({ reason: 'budget_exhausted' }))).toMatchObject({ nextStage: 'recovery', recoveryScenario: 'budget' })
    expect(classifyDiscoveryOutcome(makeResult({ reason: 'deadline_exceeded' }))).toMatchObject({ nextStage: 'recovery', recoveryScenario: 'timeout' })
    expect(classifyDiscoveryOutcome(makeResult({ reason: 'provider_unavailable' }))).toMatchObject({ nextStage: 'recovery', recoveryScenario: 'timeout' })
    expect(classifyDiscoveryOutcome(makeResult({ ok: false, reason: 'discovery_unavailable' }))).toMatchObject({ nextStage: 'recovery', recoveryScenario: 'timeout' })
    expect(classifyDiscoveryOutcome(makeResult({ reason: 'waterfall_exhausted' }))).toMatchObject({ nextStage: 'not-measurable', recoveryScenario: null, accessWithdrawn: false })
    // Reason carried only on the fallback notice is honoured too.
    expect(classifyDiscoveryOutcome(makeResult({ t2FallbackNotice: { tier: 'T2', label: 'not source-checked', reason: 'deadline_exceeded' } })).recoveryScenario).toBe('timeout')

    const paused = classifyDiscoveryOutcome(makeResult({ ok: false, reason: 'assessment_help_denied', allowLabelledT2Teaching: false }))
    expect(paused).toMatchObject({ assessmentPaused: true, allowLabelledT2Teaching: false, recoveryScenario: null })

    // Thrown errors: a capability string no longer reads as a budget "cap".
    expect(classifyDiscoveryOutcome(null, new Error('Phase G capability check failed')).recoveryScenario).toBe('timeout')

    expect(classifyDiscoveryOutcome(makeResult({ candidates: [makeCandidate()], reason: 'waterfall_exhausted' })).nextStage).toBe('lesson')
  })

  it('builds lane state strictly from server-confirmed executedLanes and never claims web search in flight', () => {
    const inFlight = buildInFlightDiscoveryLanes()
    const inFlightWeb = inFlight.find(lane => lane.id === 'web_search')!
    expect(inFlightWeb.status).toBe('held_back')
    expect(inFlight.filter(lane => lane.status === 'completed')).toHaveLength(0)
    expect(inFlight.filter(lane => lane.status === 'active').map(lane => lane.id)).toEqual(['shared_packs'])

    const budget = buildExecutedDiscoveryLanes([
      { lane: 'shared_packs', status: 'empty', matchedCount: 0 },
      { lane: 'open_oer', status: 'matched', matchedCount: 2 },
      { lane: 'citations', status: 'skipped', matchedCount: 0 },
      { lane: 'web_search', status: 'budget_exhausted', matchedCount: 0 },
    ])
    expect(budget.map(lane => [lane.id, lane.status, lane.detail])).toEqual([
      ['shared_packs', 'completed', '0 matches'],
      ['open_oer', 'completed', '2 sources ready'],
      ['citations', 'skipped', 'Skipped'],
      ['web_search', 'exhausted', 'Budget reached'],
    ])

    const deadline = buildExecutedDiscoveryLanes([
      { lane: 'shared_packs', status: 'empty', matchedCount: 0 },
      { lane: 'open_oer', status: 'deadline_exceeded', matchedCount: 0 },
    ])
    expect(deadline.find(lane => lane.id === 'open_oer')).toMatchObject({ status: 'error', detail: 'Timed out' })
    expect(deadline.find(lane => lane.id === 'web_search')).toMatchObject({ status: 'held_back', detail: 'Not run' })
    expect(deadline.some(lane => lane.detail === 'Budget reached')).toBe(false)

    const unavailable = buildExecutedDiscoveryLanes([{ lane: 'web_search', status: 'unavailable', matchedCount: 0 }])
    expect(unavailable.find(lane => lane.id === 'web_search')).toMatchObject({ status: 'error', detail: 'Unavailable' })

    const none = buildExecutedDiscoveryLanes([])
    expect(none.every(lane => lane.status !== 'completed' && lane.status !== 'active')).toBe(true)
    expect(none.every(lane => lane.detail === 'Not confirmed')).toBe(true)
    expect(buildExecutedDiscoveryLanes(undefined)).toEqual(none)
    expect(buildExecutedDiscoveryLanes([{ lane: 'bogus', status: 'matched', matchedCount: 9 }])).toEqual(none)
  })

  it('offers only committed handles with the server sourceRevision and drops stale non-T0 candidates', () => {
    const committed = makeCandidate()
    const unpersisted = makeCandidate({ id: 'cand:1111111111111111', title: 'Unpersisted candidate', sourceRevision: undefined })
    const rawHandle = makeCandidate({ id: 'exa:req_123', title: 'Raw provider handle' })
    expect(isCommittedDiscoveryCandidate(committed)).toBe(true)
    expect(isCommittedDiscoveryCandidate(unpersisted)).toBe(false)
    expect(isCommittedDiscoveryCandidate(rawHandle)).toBe(false)

    const projected = projectDiscoveryCandidatesToLiveSources([committed, unpersisted, rawHandle], 4)
    expect(projected).toHaveLength(1)
    expect(projected[0]).toMatchObject({ publicSourceId: committed.id, revision: 3, intentRevision: 4 })

    const acceptedT0 = makeSource({ publicSourceId: 'cand:bbbbbbbbbbbbbbbb', tier: 'T0', title: 'Accepted T0' })
    const staleT1 = makeSource()
    expect(reconcileCommittedDiscoverySources([staleT1, acceptedT0], [], 1).map(s => s.title)).toEqual(['Accepted T0'])

    const priorSameHandleOlder = makeSource({ publicSourceId: committed.id, id: 'fsrc_committed', revision: 1 })
    const merged = reconcileCommittedDiscoverySources([priorSameHandleOlder, staleT1], [committed], 1)
    expect(merged).toHaveLength(1)
    expect(merged[0]).toMatchObject({ id: 'fsrc_committed', revision: 3, publicSourceId: committed.id })
  })

  it('renders only the validated server T2 orientation block and suppresses it when null, disallowed, or assessment-open', () => {
    const block = buildT2OrientationBlock({ topicTitle: INTENT.title, focus: INTENT.focus, familiarity: INTENT.familiarity })
    expect(normalizeT2OrientationBlock(block)).not.toBeNull()
    expect(normalizeT2OrientationBlock({ ...block, awardsMastery: true })).toBeNull()
    expect(normalizeT2OrientationBlock({ ...block, label: 'model knowledge' })).toBeNull()
    expect(normalizeT2OrientationBlock({ ...block, useKind: 'assessment_answer' })).toBeNull()
    expect(normalizeT2OrientationBlock({ ...block, exampleOrAnalogy: '' })).toBeNull()

    const ui = projectLiveWorkspaceToUi([], INTENT, { allowLabelledT2Teaching: true, t2OrientationBlock: block })
    expect(ui.exploratoryBridge).not.toBeNull()
    expect(ui.exploratoryBridge!.paragraphs).toEqual([block.explanation, block.exampleOrAnalogy])
    expect(ui.exploratoryBridge!.heading).toBe(`Exploratory overview: ${block.topicLabel}`)
    expect(ui.exploratoryBridge!.paragraphs.join(' ')).not.toContain('While Budds checks open libraries')
    expect(validateRenderableT2Block(ui.exploratoryBridge).ok).toBe(true)
    const lessonT2 = ui.blocks.find(item => item.tier === 'T2')
    expect(lessonT2).toBeDefined()
    expect(validateRenderableT2Block(lessonT2 as never).ok).toBe(true)
    expect(validateT2TeachingBlock({ tier: 'T2', useKind: block.useKind, label: block.label, awardsMastery: false, countsAsEvidence: false }).ok).toBe(true)

    const suppressedCases = [
      projectLiveWorkspaceToUi([], INTENT, { allowLabelledT2Teaching: true, t2OrientationBlock: null }),
      projectLiveWorkspaceToUi([], INTENT, { allowLabelledT2Teaching: false, t2OrientationBlock: block }),
      projectLiveWorkspaceToUi([], INTENT, { allowLabelledT2Teaching: true, assessmentPaused: true, t2OrientationBlock: block }),
      projectLiveWorkspaceToUi([makeSource({ excerptRedactedForAssessment: true })], INTENT, { allowLabelledT2Teaching: true, t2OrientationBlock: block }),
    ]
    for (const suppressed of suppressedCases) {
      expect(suppressed.exploratoryBridge).toBeNull()
      expect(suppressed.blocks.some(item => item.tier === 'T2')).toBe(false)
    }
  })
})
