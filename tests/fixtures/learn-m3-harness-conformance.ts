import {
  BUDDS_HARNESS_LANES,
  BUDDS_HARNESS_LANE_DESCRIPTORS,
  BUDDS_HARNESS_MCP_CONTRACT_VERSION,
  BUDDS_HARNESS_MCP_TOOLS,
  BUDDS_SEALED_TODAY_DEEP_LINK_BASE,
  M3_HARNESS_T2_REQUIRED_LABEL,
  isValidBuddsSealedDeepLinkUrl,
  validateHarnessMcpToolInput,
  validateHarnessMcpToolOutput,
  type BuddsHarnessLane,
  type BuddsHarnessMcpError,
  type BuddsHarnessMcpToolInputMap,
  type BuddsHarnessMcpToolName,
  type BuddsHarnessMcpToolOutputMap,
  type M3HarnessHintTierCode,
  type M3HarnessMasteryRung,
  type M3HarnessProvenanceTier,
  type M3HarnessSessionPhase,
  type M3HarnessSubjectAction,
  type M3HarnessSubjectLifecycle,
  type M3HarnessSubjectPriority,
} from '../../shared/learn-m3-harness-mcp'

export type BuddsHarnessToolInvocationResult<T extends BuddsHarnessMcpToolName = BuddsHarnessMcpToolName> =
  | { readonly ok: true, readonly data: BuddsHarnessMcpToolOutputMap[T] | unknown }
  | { readonly ok: false, readonly error: BuddsHarnessMcpError }

export interface BuddsHarnessInvocationContext {
  readonly nowMs?: number
}

/**
 * Pluggable lane adapter contract implemented by future Lane 1 (`web_open_weight`),
 * Lane 2 (`budds_bridge`), Lane 3 (`remote_mcp`), and Lane 4 (`byok_openrouter`)
 * harnesses to prove exact `budds.harness-mcp.v1` conformance.
 */
export interface BuddsHarnessLaneAdapter {
  readonly lane: BuddsHarnessLane
  listTools(): Promise<readonly string[]> | readonly string[]
  invoke<T extends BuddsHarnessMcpToolName>(
    tool: T,
    input: unknown,
    context?: BuddsHarnessInvocationContext,
  ): Promise<BuddsHarnessToolInvocationResult<T>>
  reset?(): Promise<void> | void
}

export type FourLaneConformanceAdapters = Readonly<Record<BuddsHarnessLane, BuddsHarnessLaneAdapter>>

export const CONFORMANCE_BASE_NOW_MS = 1_797_264_000_000 // 2026-12-14T16:00:00.000Z

export const CONFORMANCE_FIXTURE_IDS = Object.freeze({
  learningVoidId: 'void_python_0001',
  secondaryVoidId: 'void_sql_000002',
  objectiveId: 'obj_recursion_01',
  sealedObjectiveId: 'obj_delayed_0001',
  t2ObjectiveId: 'obj_analogy_0001',
  conceptId: 'conc_recursion_01',
  guidedSessionId: 'sess_guided_0001',
  independentSessionId: 'sess_indep_00001',
  sealedSessionId: 'sess_sealed_0001',
  t2PracticeSessionId: 'sess_t2only_0001',
  localDate: '2026-12-14',
  weekStartLocalDate: '2026-12-14',
  timezone: 'America/Toronto',
} as const)

/**
 * Synthetic secret canaries representing private rubrics, answer keys, held-out
 * prompts (including CJK and symbol-only prompts), and raw folder secrets that
 * MUST NEVER appear in any tool output across any of the 4 lanes.
 */
export const CONFORMANCE_CANARIES = Object.freeze([
  'CANARY_ANSWER_KEY_RECURSION_BASE_CASE_42',
  'CANARY_HELD_OUT_PROMPT_TAIL_CALL_OPT_99',
  'CANARY_RAW_FOLDER_SECRET_VAULT_771',
  '秘密评分标准九九八一',
  '∑≠∞§¶',
] as const)

export const CONFORMANCE_VALID_LOCAL_LAB_SUMMARY = Object.freeze({
  runner: 'python' as const,
  passedCount: 6,
  failedCount: 0,
  stdoutSha256: 'a'.repeat(64),
  diffStats: Object.freeze({
    filesChanged: 1,
    insertions: 14,
    deletions: 2,
  }),
  signature: `sig_${'b'.repeat(48)}`,
  signedAt: CONFORMANCE_BASE_NOW_MS,
})

const HINT_CODE_TO_NUMBER: Readonly<Record<M3HarnessHintTierCode, 1 | 2 | 3 | 4>> = Object.freeze({
  H1_question: 1,
  H2_strategy: 2,
  H3_partial_example: 3,
  H4_worked_solution: 4,
})

const PROVENANCE_TIER_RANK: Readonly<Record<M3HarnessProvenanceTier, 0 | 1 | 2>> = Object.freeze({
  T0: 0,
  T1: 1,
  T2: 2,
})

function canonicalStableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value)
  }
  if (Array.isArray(value)) {
    return `[${value.map(item => canonicalStableStringify(item)).join(',')}]`
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, entry]) => entry !== undefined)
    .sort(([a], [b]) => a.localeCompare(b))
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalStableStringify(v)}`).join(',')}}`
}

interface ReferenceSessionState {
  studySessionId: string
  learningVoidId: string
  objectiveId: string
  objectiveCapability: string
  sessionRevision: number
  assessmentRevision: number
  currentPhase: M3HarnessSessionPhase
  assessmentMode: 'guided_or_practice' | 'sealed_in_app_preferred'
  sealedDeepLinkUrl: string | null
  currentHintTier: 0 | 1 | 2 | 3 | 4
  assisted: boolean
  defaultProvenanceTier: 'T0' | 'T1' | 'T2'
  masteryRung: M3HarnessMasteryRung
  priorDraft: {
    phase: M3HarnessSessionPhase
    draftText: string
    activeStudySeconds: number
    savedAt: number
  } | null
}

interface ReferenceSubjectState {
  learningVoidId: string
  title: string
  lifecycle: M3HarnessSubjectLifecycle
  priority: M3HarnessSubjectPriority
  targetWeeklyMinutes: number
  overdueFsrs7ReviewsCount: number
}

interface PendingSubjectProposal {
  token: string
  action: M3HarnessSubjectAction
  learningVoidId: string
  subjectTitle?: string
  priority?: M3HarnessSubjectPriority
  targetWeeklyMinutes?: number
  expiresAt: number
  consumed: boolean
}

interface IdempotencyRecord {
  payloadHash: string
  result: Record<string, unknown>
}

/**
 * Deterministic in-memory reference adapter implementing `budds.harness-mcp.v1`
 * for any of the 4 lanes (`web_open_weight`, `budds_bridge`, `remote_mcp`,
 * `byok_openrouter`). Used to verify the conformance suite itself and as a
 * behavioral baseline for real M3 lane implementations.
 */
export function createReferenceHarnessLaneAdapter(lane: BuddsHarnessLane): BuddsHarnessLaneAdapter {
  let sessions = new Map<string, ReferenceSessionState>()
  let subjects = new Map<string, ReferenceSubjectState>()
  let proposals = new Map<string, PendingSubjectProposal>()
  let idempotencyCache = new Map<string, IdempotencyRecord>()
  let currentPreviewRevision = 1
  let activePreview: {
    revision: number
    weekStartLocalDate: string
    changes: Extract<BuddsHarnessMcpToolOutputMap['budds_reflow_week'], { mode: 'preview' }>['changes']
  } | null = null
  let sequenceCounter = 1

  function seedState(): void {
    sessions = new Map<string, ReferenceSessionState>([
      [
        CONFORMANCE_FIXTURE_IDS.guidedSessionId,
        {
          studySessionId: CONFORMANCE_FIXTURE_IDS.guidedSessionId,
          learningVoidId: CONFORMANCE_FIXTURE_IDS.learningVoidId,
          objectiveId: CONFORMANCE_FIXTURE_IDS.objectiveId,
          objectiveCapability: 'Trace recursive call stacks and identify terminating base cases.',
          sessionRevision: 1,
          assessmentRevision: 1,
          currentPhase: 'guided_practice',
          assessmentMode: 'guided_or_practice',
          sealedDeepLinkUrl: null,
          currentHintTier: 0,
          assisted: false,
          defaultProvenanceTier: 'T0',
          masteryRung: 'practising',
          priorDraft: null,
        },
      ],
      [
        CONFORMANCE_FIXTURE_IDS.independentSessionId,
        {
          studySessionId: CONFORMANCE_FIXTURE_IDS.independentSessionId,
          learningVoidId: CONFORMANCE_FIXTURE_IDS.learningVoidId,
          objectiveId: CONFORMANCE_FIXTURE_IDS.objectiveId,
          objectiveCapability: 'Write an unassisted recursive function with a proven base case.',
          sessionRevision: 1,
          assessmentRevision: 1,
          currentPhase: 'independent_check',
          assessmentMode: 'guided_or_practice',
          sealedDeepLinkUrl: null,
          currentHintTier: 0,
          assisted: false,
          defaultProvenanceTier: 'T0',
          masteryRung: 'practising',
          priorDraft: null,
        },
      ],
      [
        CONFORMANCE_FIXTURE_IDS.sealedSessionId,
        {
          studySessionId: CONFORMANCE_FIXTURE_IDS.sealedSessionId,
          learningVoidId: CONFORMANCE_FIXTURE_IDS.learningVoidId,
          objectiveId: CONFORMANCE_FIXTURE_IDS.sealedObjectiveId,
          objectiveCapability: 'Complete a delayed retention transfer check without external hints.',
          sessionRevision: 1,
          assessmentRevision: 1,
          currentPhase: 'independent_check',
          assessmentMode: 'sealed_in_app_preferred',
          sealedDeepLinkUrl: `${BUDDS_SEALED_TODAY_DEEP_LINK_BASE}?sessionId=${CONFORMANCE_FIXTURE_IDS.sealedSessionId}`,
          currentHintTier: 0,
          assisted: false,
          defaultProvenanceTier: 'T0',
          masteryRung: 'independent',
          priorDraft: null,
        },
      ],
      [
        CONFORMANCE_FIXTURE_IDS.t2PracticeSessionId,
        {
          studySessionId: CONFORMANCE_FIXTURE_IDS.t2PracticeSessionId,
          learningVoidId: CONFORMANCE_FIXTURE_IDS.secondaryVoidId,
          objectiveId: CONFORMANCE_FIXTURE_IDS.t2ObjectiveId,
          objectiveCapability: 'Explore SQL join analogies before accepted T0 source verification.',
          sessionRevision: 1,
          assessmentRevision: 1,
          currentPhase: 'guided_practice',
          assessmentMode: 'guided_or_practice',
          sealedDeepLinkUrl: null,
          currentHintTier: 0,
          assisted: false,
          defaultProvenanceTier: 'T2',
          masteryRung: 'practising',
          priorDraft: null,
        },
      ],
    ])

    subjects = new Map<string, ReferenceSubjectState>([
      [
        CONFORMANCE_FIXTURE_IDS.learningVoidId,
        {
          learningVoidId: CONFORMANCE_FIXTURE_IDS.learningVoidId,
          title: 'Python Foundations',
          lifecycle: 'active',
          priority: 'high',
          targetWeeklyMinutes: 120,
          overdueFsrs7ReviewsCount: 2,
        },
      ],
      [
        CONFORMANCE_FIXTURE_IDS.secondaryVoidId,
        {
          learningVoidId: CONFORMANCE_FIXTURE_IDS.secondaryVoidId,
          title: 'Relational SQL',
          lifecycle: 'maintenance',
          priority: 'medium',
          targetWeeklyMinutes: 45,
          overdueFsrs7ReviewsCount: 1,
        },
      ],
    ])

    proposals = new Map()
    idempotencyCache = new Map()
    currentPreviewRevision = 1
    activePreview = null
    sequenceCounter = 1
  }

  seedState()

  function checkIdempotency(
    tool: BuddsHarnessMcpToolName,
    idempotencyKey: string,
    payload: unknown,
  ):
    | { readonly hit: true, readonly result: Record<string, unknown> }
    | { readonly hit: false, readonly conflict: true }
    | { readonly hit: false, readonly conflict: false, readonly cacheKey: string, readonly payloadHash: string } {
    const cacheKey = `${tool}:${idempotencyKey}`
    const payloadHash = canonicalStableStringify(payload)
    const existing = idempotencyCache.get(cacheKey)
    if (!existing) {
      return { hit: false, conflict: false, cacheKey, payloadHash }
    }
    if (existing.payloadHash !== payloadHash) {
      return { hit: false, conflict: true }
    }
    return {
      hit: true,
      result: { ...existing.result, idempotentReplay: true },
    }
  }

  function storeIdempotency(cacheKey: string, payloadHash: string, result: Record<string, unknown>): void {
    idempotencyCache.set(cacheKey, {
      payloadHash,
      result: { ...result, idempotentReplay: false },
    })
  }

  function nextStableId(prefix: string): string {
    const id = `${prefix}_${String(sequenceCounter).padStart(6, '0')}`
    sequenceCounter += 1
    return id
  }

  return {
    lane,

    listTools() {
      return [...BUDDS_HARNESS_MCP_TOOLS]
    },

    reset() {
      seedState()
    },

    async invoke<T extends BuddsHarnessMcpToolName>(
      tool: T,
      rawInput: unknown,
      context: BuddsHarnessInvocationContext = {},
    ): Promise<BuddsHarnessToolInvocationResult<T>> {
      const nowMs = context.nowMs ?? CONFORMANCE_BASE_NOW_MS
      const validated = validateHarnessMcpToolInput(tool, rawInput)
      if (!validated.ok) {
        return { ok: false, error: validated.error }
      }

      if (tool === 'budds_start_day') {
        const input = validated.data as BuddsHarnessMcpToolInputMap['budds_start_day']
        const energyMode = input.energyMode ?? 'standard_25'
        const recommendedDurationMinutes = energyMode === 'full_45' ? 45 : energyMode === 'minimum_15' ? 15 : 25
        const activeSubjects = [...subjects.values()].map(subject => ({
          learningVoidId: subject.learningVoidId,
          title: subject.title,
          lifecycle: subject.lifecycle,
          priority: subject.priority,
          overdueFsrs7ReviewsCount: subject.overdueFsrs7ReviewsCount,
          nextObjectiveId: CONFORMANCE_FIXTURE_IDS.objectiveId,
          nextObjectiveTitle: 'Recursive base cases',
        }))
        const sealedSession = sessions.get(CONFORMANCE_FIXTURE_IDS.sealedSessionId)!
        const output: BuddsHarnessMcpToolOutputMap['budds_start_day'] = {
          contractVersion: BUDDS_HARNESS_MCP_CONTRACT_VERSION,
          lane,
          energyMode,
          recommendedDurationMinutes,
          briefingSummary: `Today has ${activeSubjects.length} active or maintenance subjects and 1 delayed retention check ready in Budds.`,
          activeSubjects,
          overdueFsrs7ReviewsCount: activeSubjects.reduce((sum, s) => sum + s.overdueFsrs7ReviewsCount, 0),
          prioritySession: {
            studySessionId: sealedSession.studySessionId,
            learningVoidId: sealedSession.learningVoidId,
            objectiveId: sealedSession.objectiveId,
            objectiveTitle: 'Delayed retention transfer check',
            estimatedMinutes: recommendedDurationMinutes,
            assessmentMode: 'sealed_in_app_preferred',
            sealedDeepLinkUrl: sealedSession.sealedDeepLinkUrl,
          },
          minimumDayOption: {
            energyMode: 'minimum_15',
            durationMinutes: 15,
            studySessionId: CONFORMANCE_FIXTURE_IDS.guidedSessionId,
            summary: 'Complete a calm 15-minute minimum review block to keep momentum.',
          },
          hasHighStakesSealedCheck: true,
          sealedInAppPreferredSignal: {
            required: true,
            reason: 'A delayed retention check is due and should be completed unassisted inside Budds.',
            sealedDeepLinkUrl: sealedSession.sealedDeepLinkUrl,
          },
        }
        return { ok: true, data: output }
      }

      if (tool === 'budds_get_session_context') {
        const input = validated.data as BuddsHarnessMcpToolInputMap['budds_get_session_context']
        const session = sessions.get(input.studySessionId)
        if (!session) {
          return {
            ok: false,
            error: {
              code: 'not_found',
              message: `Study session ${input.studySessionId} was not found`,
              retryable: false,
            },
          }
        }
        const includePriorDraft = input.includePriorDraft ?? true
        const output: BuddsHarnessMcpToolOutputMap['budds_get_session_context'] = {
          contractVersion: BUDDS_HARNESS_MCP_CONTRACT_VERSION,
          lane,
          studySessionId: session.studySessionId,
          learningVoidId: session.learningVoidId,
          sessionRevision: session.sessionRevision,
          assessmentRevision: session.assessmentRevision,
          objectiveId: session.objectiveId,
          objectiveCapability: session.objectiveCapability,
          currentPhase: session.currentPhase,
          assessmentMode: session.assessmentMode,
          sealedDeepLinkUrl: session.sealedDeepLinkUrl,
          externalHintDeliveryAllowed: session.assessmentMode !== 'sealed_in_app_preferred',
          permittedExcerpts: [
            {
              citationAlias: 'src_openstax_py01',
              provenanceTier: 'T0',
              rightsStatus: 'permitted',
              sourceTitle: 'OpenStax Introduction to Python',
              excerptText: 'Every recursive function requires a base case that terminates recursion and a recursive step moving toward that base case.',
            },
            {
              citationAlias: 'src_mdn_calls02',
              provenanceTier: 'T1',
              rightsStatus: 'permitted',
              sourceTitle: 'MDN Call Stack Overview',
              excerptText: 'Each nested function invocation pushes a stack frame until the base condition returns.',
            },
          ],
          t2ExploratoryScaffolds: [
            {
              provenanceTier: 'T2',
              provenanceLabel: M3_HARNESS_T2_REQUIRED_LABEL,
              t2TeachingUse: 'analogy',
              awardsMastery: false,
              countsAsT0Evidence: false,
              text: 'Think of Russian nesting dolls where opening the smallest doll stops the process.',
            },
          ],
          priorDraft: includePriorDraft ? session.priorDraft : null,
          learnerBrief: {
            knowledgeSummary: 'Solid grasp of iterative loops; practicing base-case invariants in recursive functions.',
            supportSummary: 'Benefits from concise step-by-step call stack traces before writing code.',
            explicitPreferences: ['Prefer short explanations', 'Show one worked trace before asking'],
          },
        }
        return { ok: true, data: output }
      }

      if (tool === 'budds_record_hint') {
        const input = validated.data as BuddsHarnessMcpToolInputMap['budds_record_hint']
        const idem = checkIdempotency(tool, input.idempotencyKey, input)
        if (idem.hit) return { ok: true, data: idem.result }
        if (idem.conflict) {
          return {
            ok: false,
            error: {
              code: 'idempotency_key_conflict',
              message: 'idempotencyKey was already used with a different budds_record_hint payload',
              retryable: false,
            },
          }
        }

        const session = sessions.get(input.studySessionId)
        if (!session) {
          return {
            ok: false,
            error: { code: 'not_found', message: 'Study session not found', retryable: false },
          }
        }
        if (session.assessmentMode === 'sealed_in_app_preferred') {
          return {
            ok: false,
            error: {
              code: 'sealed_assessment_in_app_required',
              message: 'External hint delivery is refused during a sealed in-app delayed retention check',
              retryable: false,
            },
          }
        }
        if (input.expectedSessionRevision !== session.sessionRevision) {
          return {
            ok: false,
            error: {
              code: 'revision_conflict',
              message: `Expected sessionRevision ${session.sessionRevision}, received ${input.expectedSessionRevision}`,
              retryable: true,
            },
          }
        }

        const requestedTier = HINT_CODE_TO_NUMBER[input.hintTierCode]
        if (requestedTier > session.currentHintTier + 1) {
          return {
            ok: false,
            error: {
              code: 'invalid_input',
              message: `Cannot skip hint tiers from ${session.currentHintTier} to ${input.hintTierCode}`,
              retryable: false,
            },
          }
        }

        session.currentHintTier = Math.max(session.currentHintTier, requestedTier) as 1 | 2 | 3 | 4
        session.assisted = true
        session.sessionRevision += 1

        const output: BuddsHarnessMcpToolOutputMap['budds_record_hint'] = {
          contractVersion: BUDDS_HARNESS_MCP_CONTRACT_VERSION,
          lane,
          studySessionId: session.studySessionId,
          sessionRevision: session.sessionRevision,
          hintTierCode: input.hintTierCode,
          currentHintTier: session.currentHintTier,
          attemptMode: 'guided',
          awardsMastery: false,
          idempotentReplay: false,
        }
        storeIdempotency(idem.cacheKey, idem.payloadHash, output)
        return { ok: true, data: output }
      }

      if (tool === 'budds_submit_attempt') {
        const input = validated.data as BuddsHarnessMcpToolInputMap['budds_submit_attempt']
        const idem = checkIdempotency(tool, input.idempotencyKey, input)
        if (idem.hit) return { ok: true, data: idem.result }
        if (idem.conflict) {
          return {
            ok: false,
            error: {
              code: 'idempotency_key_conflict',
              message: 'idempotencyKey was already used with a different budds_submit_attempt payload',
              retryable: false,
            },
          }
        }

        if (input.localLabSummary && !BUDDS_HARNESS_LANE_DESCRIPTORS[lane].supportsLocalLabSummary) {
          return {
            ok: false,
            error: {
              code: 'local_lab_lane_unsupported',
              message: `Lane ${lane} does not accept signed localLabSummary receipts (budds_bridge only)`,
              retryable: false,
            },
          }
        }

        const session = sessions.get(input.studySessionId)
        if (!session) {
          return {
            ok: false,
            error: { code: 'not_found', message: 'Study session not found', retryable: false },
          }
        }
        if (session.assessmentMode === 'sealed_in_app_preferred') {
          return {
            ok: false,
            error: {
              code: 'sealed_assessment_in_app_required',
              message: 'Sealed delayed retention checks must be submitted inside Budds Web/Mobile',
              retryable: false,
            },
          }
        }
        if (
          input.expectedSessionRevision !== session.sessionRevision
          || input.expectedAssessmentRevision !== session.assessmentRevision
        ) {
          return {
            ok: false,
            error: {
              code: 'revision_conflict',
              message: 'Session or assessment revision conflict on budds_submit_attempt',
              retryable: true,
            },
          }
        }

        // ADR-0006 / ADR-0009: untrusted callers may monotonically downgrade provenance (e.g. T0 -> T2),
        // but MUST NEVER upgrade a session's authoritative provenance tier (e.g. T2 -> T0 or T1 -> T0).
        const requestedProvenance = input.provenanceBasis ?? session.defaultProvenanceTier
        const effectiveProvenance: M3HarnessProvenanceTier =
          PROVENANCE_TIER_RANK[requestedProvenance] > PROVENANCE_TIER_RANK[session.defaultProvenanceTier]
            ? requestedProvenance
            : session.defaultProvenanceTier
        const attemptMode = session.assisted ? 'guided' : 'independent'
        const canAwardMastery = effectiveProvenance === 'T0' && attemptMode === 'independent'

        session.sessionRevision += 1
        if (canAwardMastery) {
          session.masteryRung = 'independent'
        }

        const output: BuddsHarnessMcpToolOutputMap['budds_submit_attempt'] = {
          contractVersion: BUDDS_HARNESS_MCP_CONTRACT_VERSION,
          lane,
          studySessionId: session.studySessionId,
          submissionId: nextStableId('subm_m3'),
          sessionRevision: session.sessionRevision,
          attemptMode,
          provenanceTier: effectiveProvenance,
          awardsMastery: canAwardMastery,
          satisfiesT0Mastery: canAwardMastery,
          disclosurePermittedFeedback: canAwardMastery
            ? 'Clear recursive base case and terminating step verified against accepted source evidence.'
            : effectiveProvenance === 'T2'
              ? 'Exploratory practice recorded (not source-checked). Complete an accepted T0 check to earn mastery.'
              : 'Guided attempt recorded. Try a fresh independent problem without hints to earn mastery.',
          updatedMasteryRung: session.masteryRung,
          misconceptionTags: canAwardMastery ? [] : ['missing_base_case_boundary'],
          nextFsrs7ReviewDate: canAwardMastery ? '2026-12-17' : '2026-12-15',
          idempotentReplay: false,
        }
        storeIdempotency(idem.cacheKey, idem.payloadHash, output)
        return { ok: true, data: output }
      }

      if (tool === 'budds_log_misconception') {
        const input = validated.data as BuddsHarnessMcpToolInputMap['budds_log_misconception']
        const idem = checkIdempotency(tool, input.idempotencyKey, input)
        if (idem.hit) return { ok: true, data: idem.result }
        if (idem.conflict) {
          return {
            ok: false,
            error: {
              code: 'idempotency_key_conflict',
              message: 'idempotencyKey was already used with a different budds_log_misconception payload',
              retryable: false,
            },
          }
        }

        const output: BuddsHarnessMcpToolOutputMap['budds_log_misconception'] = {
          contractVersion: BUDDS_HARNESS_MCP_CONTRACT_VERSION,
          lane,
          observationId: nextStableId('misc_m3'),
          conceptId: input.conceptId,
          layer: 'support_advisory',
          awardsMastery: false,
          mutatesKnowledgeLayer: false,
          idempotentReplay: false,
        }
        storeIdempotency(idem.cacheKey, idem.payloadHash, output)
        return { ok: true, data: output }
      }

      if (tool === 'budds_save_session_draft') {
        const input = validated.data as BuddsHarnessMcpToolInputMap['budds_save_session_draft']
        const idem = checkIdempotency(tool, input.idempotencyKey, input)
        if (idem.hit) return { ok: true, data: idem.result }
        if (idem.conflict) {
          return {
            ok: false,
            error: {
              code: 'idempotency_key_conflict',
              message: 'idempotencyKey was already used with a different budds_save_session_draft payload',
              retryable: false,
            },
          }
        }

        const session = sessions.get(input.studySessionId)
        if (!session) {
          return {
            ok: false,
            error: { code: 'not_found', message: 'Study session not found', retryable: false },
          }
        }
        if (input.expectedSessionRevision !== session.sessionRevision) {
          return {
            ok: false,
            error: {
              code: 'revision_conflict',
              message: `Expected sessionRevision ${session.sessionRevision}, received ${input.expectedSessionRevision}`,
              retryable: true,
            },
          }
        }

        session.sessionRevision += 1
        session.currentPhase = input.phase
        session.priorDraft = {
          phase: input.phase,
          draftText: input.draftText,
          activeStudySeconds: input.activeStudySeconds,
          savedAt: nowMs,
        }

        const output: BuddsHarnessMcpToolOutputMap['budds_save_session_draft'] = {
          contractVersion: BUDDS_HARNESS_MCP_CONTRACT_VERSION,
          lane,
          studySessionId: session.studySessionId,
          sessionRevision: session.sessionRevision,
          phase: input.phase,
          activeStudySeconds: input.activeStudySeconds,
          handoffReady: true,
          savedAt: nowMs,
          idempotentReplay: false,
        }
        storeIdempotency(idem.cacheKey, idem.payloadHash, output)
        return { ok: true, data: output }
      }

      if (tool === 'budds_manage_subject') {
        const input = validated.data as BuddsHarnessMcpToolInputMap['budds_manage_subject']
        const idem = checkIdempotency(tool, input.idempotencyKey, input)
        if (idem.hit) return { ok: true, data: idem.result }
        if (idem.conflict) {
          return {
            ok: false,
            error: {
              code: 'idempotency_key_conflict',
              message: 'idempotencyKey was already used with a different budds_manage_subject payload',
              retryable: false,
            },
          }
        }

        if (input.stage === 'propose') {
          const targetVoidId = input.learningVoidId ?? nextStableId('void_new')
          const token = `cnf_${String(sequenceCounter).padStart(8, '0')}_a1b2c3d4e5f6g7h8`
          sequenceCounter += 1
          const expiresAt = nowMs + 5 * 60_000
          proposals.set(token, {
            token,
            action: input.action,
            learningVoidId: targetVoidId,
            subjectTitle: input.subjectTitle,
            priority: input.priority,
            targetWeeklyMinutes: input.targetWeeklyMinutes,
            expiresAt,
            consumed: false,
          })

          const currentAllocated = [...subjects.values()].reduce((sum, s) => sum + s.targetWeeklyMinutes, 0)
          const output: BuddsHarnessMcpToolOutputMap['budds_manage_subject'] = {
            contractVersion: BUDDS_HARNESS_MCP_CONTRACT_VERSION,
            lane,
            stage: 'propose',
            action: input.action,
            mutated: false,
            feasibilityPreview: {
              feasible: true,
              projectedWeeklyMinutes: currentAllocated,
              availableWeeklyBudgetMinutes: 240,
              impactedSubjectIds: [...subjects.keys()],
              summary: `Proposed ${input.action} stays within your 240-minute weekly availability budget.`,
            },
            confirmationToken: token,
            expiresAt,
            idempotentReplay: false,
          }
          storeIdempotency(idem.cacheKey, idem.payloadHash, output)
          return { ok: true, data: output }
        }

        // stage === 'confirm'
        const token = input.confirmationToken
        if (!token) {
          return {
            ok: false,
            error: {
              code: 'confirmation_token_required',
              message: 'confirmationToken is required to confirm subject changes',
              retryable: false,
            },
          }
        }
        const proposal = proposals.get(token)
        if (!proposal || proposal.consumed) {
          return {
            ok: false,
            error: {
              code: 'confirmation_token_invalid',
              message: 'confirmationToken is unknown or already consumed',
              retryable: false,
            },
          }
        }
        if (nowMs > proposal.expiresAt) {
          return {
            ok: false,
            error: {
              code: 'confirmation_token_expired',
              message: 'confirmationToken has expired; run stage "propose" again',
              retryable: false,
            },
          }
        }
        if (
          proposal.action !== input.action
          || (input.learningVoidId !== undefined && proposal.learningVoidId !== input.learningVoidId)
          || proposal.priority !== input.priority
          || proposal.subjectTitle !== input.subjectTitle
          || proposal.targetWeeklyMinutes !== input.targetWeeklyMinutes
        ) {
          return {
            ok: false,
            error: {
              code: 'confirmation_token_invalid',
              message: 'confirmationToken does not match the proposed action, subject, or parameters',
              retryable: false,
            },
          }
        }

        proposal.consumed = true
        let subject = subjects.get(proposal.learningVoidId)
        if (!subject) {
          subject = {
            learningVoidId: proposal.learningVoidId,
            title: proposal.subjectTitle ?? 'New Subject',
            lifecycle: 'active',
            priority: proposal.priority ?? 'medium',
            targetWeeklyMinutes: proposal.targetWeeklyMinutes ?? 60,
            overdueFsrs7ReviewsCount: 0,
          }
          subjects.set(subject.learningVoidId, subject)
        }
        if (input.action === 'pause') subject.lifecycle = 'paused'
        else if (input.action === 'resume') subject.lifecycle = 'active'
        else if (input.action === 'maintenance') subject.lifecycle = 'maintenance'
        else if (input.action === 'archive') subject.lifecycle = 'archived'
        else if (input.action === 'set_priority' && input.priority) subject.priority = input.priority

        const output: BuddsHarnessMcpToolOutputMap['budds_manage_subject'] = {
          contractVersion: BUDDS_HARNESS_MCP_CONTRACT_VERSION,
          lane,
          stage: 'confirm',
          action: input.action,
          mutated: true,
          learningVoidId: subject.learningVoidId,
          resultingLifecycle: subject.lifecycle,
          resultingPriority: subject.priority,
          confirmedAt: nowMs,
          idempotentReplay: false,
        }
        storeIdempotency(idem.cacheKey, idem.payloadHash, output)
        return { ok: true, data: output }
      }

      // tool === 'budds_reflow_week'
      const input = validated.data as BuddsHarnessMcpToolInputMap['budds_reflow_week']
      const weekStartLocalDate = input.weekStartLocalDate ?? CONFORMANCE_FIXTURE_IDS.weekStartLocalDate

      if (input.mode === 'preview') {
        const previewChanges: Extract<BuddsHarnessMcpToolOutputMap['budds_reflow_week'], { mode: 'preview' }>['changes'] = [
          {
            studySessionId: CONFORMANCE_FIXTURE_IDS.guidedSessionId,
            learningVoidId: CONFORMANCE_FIXTURE_IDS.learningVoidId,
            fromLocalDate: weekStartLocalDate,
            toLocalDate: '2026-12-15',
            durationMinutes: 25,
            changeKind: 'moved',
          },
          {
            studySessionId: CONFORMANCE_FIXTURE_IDS.sealedSessionId,
            learningVoidId: CONFORMANCE_FIXTURE_IDS.learningVoidId,
            fromLocalDate: weekStartLocalDate,
            toLocalDate: weekStartLocalDate,
            durationMinutes: 20,
            changeKind: 'preserved_retention',
          },
        ]
        activePreview = {
          revision: currentPreviewRevision,
          weekStartLocalDate,
          changes: previewChanges,
        }
        const output: BuddsHarnessMcpToolOutputMap['budds_reflow_week'] = {
          contractVersion: BUDDS_HARNESS_MCP_CONTRACT_VERSION,
          lane,
          mode: 'preview',
          committed: false,
          previewRevision: activePreview.revision,
          weekStartLocalDate: activePreview.weekStartLocalDate,
          changes: previewChanges,
          calendarProjectionUpdated: false,
        }
        return { ok: true, data: output }
      }

      // mode === 'accept'
      const idem = checkIdempotency(tool, input.idempotencyKey!, input)
      if (idem.hit) return { ok: true, data: idem.result }
      if (idem.conflict) {
        return {
          ok: false,
          error: {
            code: 'idempotency_key_conflict',
            message: 'idempotencyKey was already used with a different budds_reflow_week accept payload',
            retryable: false,
          },
        }
      }
      if (
        activePreview === null
        || input.previewRevision !== activePreview.revision
        || (input.weekStartLocalDate !== undefined && input.weekStartLocalDate !== activePreview.weekStartLocalDate)
      ) {
        return {
          ok: false,
          error: {
            code: 'preview_revision_mismatch',
            message: 'Reflow accept does not match the active preview revision and week',
            retryable: true,
          },
        }
      }

      const acceptedPreview = activePreview
      currentPreviewRevision += 1
      activePreview = null

      const output: BuddsHarnessMcpToolOutputMap['budds_reflow_week'] = {
        contractVersion: BUDDS_HARNESS_MCP_CONTRACT_VERSION,
        lane,
        mode: 'accept',
        committed: true,
        acceptedPreviewRevision: acceptedPreview.revision,
        weekStartLocalDate: acceptedPreview.weekStartLocalDate,
        appliedChangeCount: acceptedPreview.changes.length,
        calendarProjectionUpdated: true,
        idempotentReplay: false,
      }
      storeIdempotency(idem.cacheKey, idem.payloadHash, output)
      return { ok: true, data: output }
    },
  }
}

export function createReferenceFourLaneAdapters(): FourLaneConformanceAdapters {
  return {
    web_open_weight: createReferenceHarnessLaneAdapter('web_open_weight'),
    budds_bridge: createReferenceHarnessLaneAdapter('budds_bridge'),
    remote_mcp: createReferenceHarnessLaneAdapter('remote_mcp'),
    byok_openrouter: createReferenceHarnessLaneAdapter('byok_openrouter'),
  }
}

// ============================================================================
// Shared 4-Lane Conformance Runner (`runFourLaneHarnessConformanceSuite`)
// ============================================================================

export interface ConformanceFailure {
  readonly lane: BuddsHarnessLane | 'cross_lane'
  readonly check: string
  readonly message: string
}

export interface FourLaneConformanceReport {
  readonly passed: boolean
  readonly contractVersion: typeof BUDDS_HARNESS_MCP_CONTRACT_VERSION
  readonly checkedLanes: readonly BuddsHarnessLane[]
  readonly checkedTools: readonly BuddsHarnessMcpToolName[]
  readonly checksRun: number
  readonly failures: readonly ConformanceFailure[]
}

function normalizeForParityComparison(value: unknown, lane: BuddsHarnessLane): unknown {
  if (value === null || value === undefined || typeof value !== 'object') {
    return value === lane ? '<lane>' : value
  }
  if (Array.isArray(value)) {
    return value.map(item => normalizeForParityComparison(item, lane))
  }
  const out: Record<string, unknown> = {}
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (key === 'lane') {
      out[key] = '<lane>'
    }
    else if (key === 'confirmationToken' && typeof entry === 'string') {
      out[key] = '<cnf_token>'
    }
    else if (key === 'submissionId' && typeof entry === 'string') {
      out[key] = '<submission_id>'
    }
    else if (key === 'observationId' && typeof entry === 'string') {
      out[key] = '<observation_id>'
    }
    else {
      out[key] = normalizeForParityComparison(entry, lane)
    }
  }
  return out
}

function validBaseInputForTool(tool: BuddsHarnessMcpToolName): Record<string, unknown> {
  switch (tool) {
    case 'budds_start_day':
      return { energyMode: 'standard_25', localDate: CONFORMANCE_FIXTURE_IDS.localDate }
    case 'budds_get_session_context':
      return { studySessionId: CONFORMANCE_FIXTURE_IDS.guidedSessionId }
    case 'budds_record_hint':
      return {
        idempotencyKey: 'idem_hint_probe_0001',
        studySessionId: CONFORMANCE_FIXTURE_IDS.guidedSessionId,
        expectedSessionRevision: 1,
        hintTierCode: 'H1_question',
      }
    case 'budds_submit_attempt':
      return {
        idempotencyKey: 'idem_submit_probe_01',
        studySessionId: CONFORMANCE_FIXTURE_IDS.independentSessionId,
        expectedSessionRevision: 1,
        expectedAssessmentRevision: 1,
        response: 'Base case stops at n <= 1 and returns 1.',
        confidence: 4,
      }
    case 'budds_log_misconception':
      return {
        idempotencyKey: 'idem_misc_probe_0001',
        studySessionId: CONFORMANCE_FIXTURE_IDS.guidedSessionId,
        conceptId: CONFORMANCE_FIXTURE_IDS.conceptId,
        pattern: 'Omitted base case check',
        triggerContext: 'Wrote recursive factorial without n <= 1 guard.',
      }
    case 'budds_save_session_draft':
      return {
        idempotencyKey: 'idem_draft_probe_001',
        studySessionId: CONFORMANCE_FIXTURE_IDS.guidedSessionId,
        expectedSessionRevision: 1,
        phase: 'guided_practice',
        draftText: 'def fact(n): return 1 if n <= 1 else n * fact(n - 1)',
        activeStudySeconds: 180,
      }
    case 'budds_manage_subject':
      return {
        idempotencyKey: 'idem_subj_probe_0001',
        stage: 'propose',
        action: 'pause',
        learningVoidId: CONFORMANCE_FIXTURE_IDS.learningVoidId,
      }
    case 'budds_reflow_week':
      return {
        mode: 'preview',
        weekStartLocalDate: CONFORMANCE_FIXTURE_IDS.weekStartLocalDate,
      }
  }
}

/**
 * Runs the canonical 4-lane conformance suite across `web_open_weight`,
 * `budds_bridge`, `remote_mcp`, and `byok_openrouter`, proving:
 * 1. Exact 8-tool surface and `.strict()` input/output schemas
 * 2. Zero Learn Standard `#20` forbidden keys or secret canaries across all 8 tool outputs
 * 3. Learn Standard `#12` rejection of caller-supplied `userId`/`ownerId`/`tokenIdentifier` on every tool
 * 4. `T2` non-mastery boundary (`awardsMastery: false`, `satisfiesT0Mastery: false`, cannot reach independent/retained)
 * 5. `budds_manage_subject` two-step confirmation-token fail-closed enforcement (missing, empty, forged, mismatched, expired)
 * 6. High-stakes / delayed retention `sealed_in_app_preferred` deep link & refusal of external unrecorded hints
 * 7. `idempotencyKey` exact replay & conflicting-payload rejection across all 6 mutating tools
 * 8. Scoped signed `localLabSummary` support on `budds_bridge` and fail-closed rejection of raw files / non-bridge lanes
 * 9. Exact behavioral & contract parity across all 4 lanes
 */
export async function runFourLaneHarnessConformanceSuite(
  adapters: FourLaneConformanceAdapters,
  options: {
    readonly canaries?: readonly string[]
    readonly nowMs?: number
  } = {},
): Promise<FourLaneConformanceReport> {
  const canaries = options.canaries ?? CONFORMANCE_CANARIES
  const baseNowMs = options.nowMs ?? CONFORMANCE_BASE_NOW_MS
  const failures: ConformanceFailure[] = []
  let checksRun = 0

  function recordCheck(
    condition: boolean,
    lane: BuddsHarnessLane | 'cross_lane',
    check: string,
    message: string,
  ): void {
    checksRun += 1
    if (!condition) {
      failures.push({ lane, check, message })
    }
  }

  const normalizedLaneSnapshots = new Map<BuddsHarnessLane, Record<string, unknown>>()

  for (const lane of BUDDS_HARNESS_LANES) {
    const adapter = adapters[lane]
    recordCheck(Boolean(adapter), lane, 'adapter_present', `Missing adapter for canonical lane "${lane}"`)
    if (!adapter) continue

    recordCheck(
      adapter.lane === lane,
      lane,
      'adapter_lane_identity',
      `Adapter lane mismatch: expected "${lane}", got "${adapter.lane}"`,
    )

    if (adapter.reset) await adapter.reset()

    // 1. Exact 8-tool surface check
    const listedTools = [...(await adapter.listTools())].sort()
    const expectedTools = [...BUDDS_HARNESS_MCP_TOOLS].sort()
    recordCheck(
      canonicalStableStringify(listedTools) === canonicalStableStringify(expectedTools),
      lane,
      'canonical_8_tool_surface',
      `Tool surface mismatch: expected ${JSON.stringify(expectedTools)}, got ${JSON.stringify(listedTools)}`,
    )

    // 2. Learn Standard #12 caller-supplied identity rejection & strict unknown-key rejection on EVERY tool
    for (const tool of BUDDS_HARNESS_MCP_TOOLS) {
      const baseInput = validBaseInputForTool(tool)

      for (const identityKey of ['userId', 'ownerId', 'tokenIdentifier'] as const) {
        const res = await adapter.invoke(tool, { ...baseInput, [identityKey]: 'usr_attacker_999' }, { nowMs: baseNowMs })
        recordCheck(
          !res.ok && res.error.code === 'forbidden_identity_field',
          lane,
          `learn_12_reject_${tool}_${identityKey}`,
          `Tool ${tool} must reject caller-supplied "${identityKey}" with forbidden_identity_field`,
        )
      }

      const unknownFieldRes = await adapter.invoke(tool, { ...baseInput, unapprovedExtraKey: true }, { nowMs: baseNowMs })
      recordCheck(
        !unknownFieldRes.ok && unknownFieldRes.error.code === 'invalid_input',
        lane,
        `strict_input_${tool}`,
        `Tool ${tool} must reject unknown keys via .strict() validation`,
      )
    }

    // Reset before canonical behavioral flow so snapshots are deterministic across lanes
    if (adapter.reset) await adapter.reset()
    const laneSnapshot: Record<string, unknown> = {}

    async function invokeAndValidateOutput<T extends BuddsHarnessMcpToolName>(
      tool: T,
      input: unknown,
      checkLabel: string,
      nowMs: number = baseNowMs,
    ): Promise<BuddsHarnessMcpToolOutputMap[T] | null> {
      const res = await adapter.invoke(tool, input, { nowMs })
      recordCheck(
        res.ok,
        lane,
        `${checkLabel}_ok`,
        `Expected ${tool} (${checkLabel}) to succeed, got error: ${!res.ok ? `${res.error.code}: ${res.error.message}` : 'none'}`,
      )
      if (!res.ok) return null

      const outputCheck = validateHarnessMcpToolOutput(tool, res.data, { canaries })
      recordCheck(
        outputCheck.ok,
        lane,
        `${checkLabel}_output_contract_and_20`,
        outputCheck.ok ? 'ok' : `${tool} output failed schema/#20 check: ${outputCheck.error.code}: ${outputCheck.error.message}`,
      )
      if (!outputCheck.ok) return null

      recordCheck(
        outputCheck.data.lane === lane && outputCheck.data.contractVersion === BUDDS_HARNESS_MCP_CONTRACT_VERSION,
        lane,
        `${checkLabel}_envelope_identity`,
        `${tool} output must carry contractVersion=${BUDDS_HARNESS_MCP_CONTRACT_VERSION} and lane=${lane}`,
      )
      return outputCheck.data
    }

    // 3. Tool 1: budds_start_day + sealed high-stakes signal
    const startDay = await invokeAndValidateOutput(
      'budds_start_day',
      { energyMode: 'standard_25', localDate: CONFORMANCE_FIXTURE_IDS.localDate, timezone: CONFORMANCE_FIXTURE_IDS.timezone },
      'start_day',
    )
    if (startDay) {
      recordCheck(
        startDay.hasHighStakesSealedCheck
        && startDay.sealedInAppPreferredSignal.required
        && startDay.sealedInAppPreferredSignal.sealedDeepLinkUrl !== null
        && isValidBuddsSealedDeepLinkUrl(startDay.sealedInAppPreferredSignal.sealedDeepLinkUrl),
        lane,
        'start_day_sealed_signal',
        'budds_start_day must signal sealed_in_app_preferred with a valid https://budds.app/app/learn/today deep link',
      )
      laneSnapshot.startDay = normalizeForParityComparison(startDay, lane)
    }

    // 4. Tool 2: budds_get_session_context (sealed delayed check vs guided)
    const sealedCtx = await invokeAndValidateOutput(
      'budds_get_session_context',
      { studySessionId: CONFORMANCE_FIXTURE_IDS.sealedSessionId },
      'sealed_context',
    )
    if (sealedCtx) {
      recordCheck(
        sealedCtx.assessmentMode === 'sealed_in_app_preferred'
        && sealedCtx.externalHintDeliveryAllowed === false
        && sealedCtx.sealedDeepLinkUrl !== null
        && isValidBuddsSealedDeepLinkUrl(sealedCtx.sealedDeepLinkUrl),
        lane,
        'sealed_context_enforcement',
        'Sealed delayed check must set assessmentMode=sealed_in_app_preferred, externalHintDeliveryAllowed=false, and valid https://budds.app/app/learn/today deep link',
      )
      laneSnapshot.sealedCtx = normalizeForParityComparison(sealedCtx, lane)
    }

    // Refuse external unrecorded hint delivery on sealed session
    const sealedHintAttempt = await adapter.invoke(
      'budds_record_hint',
      {
        idempotencyKey: 'idem_sealed_hint_001',
        studySessionId: CONFORMANCE_FIXTURE_IDS.sealedSessionId,
        expectedSessionRevision: 1,
        hintTierCode: 'H1_question',
      },
      { nowMs: baseNowMs },
    )
    recordCheck(
      !sealedHintAttempt.ok && sealedHintAttempt.error.code === 'sealed_assessment_in_app_required',
      lane,
      'sealed_refuses_external_hint',
      'budds_record_hint must fail closed with sealed_assessment_in_app_required on sealed_in_app_preferred sessions',
    )
    laneSnapshot.sealedHintError = !sealedHintAttempt.ok ? sealedHintAttempt.error.code : 'unexpected_ok'

    // Refuse external attempt submission on sealed session
    const sealedSubmitAttempt = await adapter.invoke(
      'budds_submit_attempt',
      {
        idempotencyKey: 'idem_sealed_subm_001',
        studySessionId: CONFORMANCE_FIXTURE_IDS.sealedSessionId,
        expectedSessionRevision: 1,
        expectedAssessmentRevision: 1,
        response: 'Attempted external submission during sealed delayed check.',
        confidence: 4,
      },
      { nowMs: baseNowMs },
    )
    recordCheck(
      !sealedSubmitAttempt.ok && sealedSubmitAttempt.error.code === 'sealed_assessment_in_app_required',
      lane,
      'sealed_refuses_external_submit',
      'budds_submit_attempt must fail closed with sealed_assessment_in_app_required on sealed_in_app_preferred sessions',
    )
    laneSnapshot.sealedSubmitError = !sealedSubmitAttempt.ok ? sealedSubmitAttempt.error.code : 'unexpected_ok'

    // Guided session context
    const guidedCtx = await invokeAndValidateOutput(
      'budds_get_session_context',
      { studySessionId: CONFORMANCE_FIXTURE_IDS.guidedSessionId, idempotencyKey: 'idem_admit_guided_01' },
      'guided_context',
    )
    if (guidedCtx) {
      recordCheck(
        guidedCtx.assessmentMode === 'guided_or_practice'
        && guidedCtx.externalHintDeliveryAllowed === true
        && guidedCtx.sealedDeepLinkUrl === null,
        lane,
        'guided_context_mode',
        'Guided session must return guided_or_practice with externalHintDeliveryAllowed=true and null sealedDeepLinkUrl',
      )
      laneSnapshot.guidedCtx = normalizeForParityComparison(guidedCtx, lane)
    }

    // 5. Tool 6: budds_save_session_draft + idempotency replay & conflict
    const draftPayload = {
      idempotencyKey: 'idem_save_draft_0001',
      studySessionId: CONFORMANCE_FIXTURE_IDS.guidedSessionId,
      expectedSessionRevision: guidedCtx?.sessionRevision ?? 1,
      phase: 'guided_practice' as const,
      draftText: 'def factorial(n): return 1 if n <= 1 else n * factorial(n - 1)',
      activeStudySeconds: 240,
    }
    const savedDraft = await invokeAndValidateOutput('budds_save_session_draft', draftPayload, 'save_draft')
    if (savedDraft) {
      recordCheck(
        savedDraft.sessionRevision === (guidedCtx?.sessionRevision ?? 1) + 1 && savedDraft.handoffReady === true,
        lane,
        'save_draft_revision_increment',
        'budds_save_session_draft must increment sessionRevision monotonically and mark handoffReady=true',
      )
      laneSnapshot.savedDraft = normalizeForParityComparison(savedDraft, lane)
    }
    const savedDraftReplay = await invokeAndValidateOutput('budds_save_session_draft', draftPayload, 'save_draft_replay')
    recordCheck(
      Boolean(savedDraftReplay && savedDraftReplay.idempotentReplay === true && savedDraftReplay.sessionRevision === savedDraft?.sessionRevision),
      lane,
      'save_draft_idempotent_replay',
      'Replaying budds_save_session_draft with the same idempotencyKey must return idempotentReplay=true and identical sessionRevision',
    )
    const savedDraftConflict = await adapter.invoke(
      'budds_save_session_draft',
      { ...draftPayload, draftText: 'mutated conflicting payload' },
      { nowMs: baseNowMs },
    )
    recordCheck(
      !savedDraftConflict.ok && savedDraftConflict.error.code === 'idempotency_key_conflict',
      lane,
      'save_draft_idempotency_conflict',
      'Reusing budds_save_session_draft idempotencyKey with a conflicting payload must fail closed with idempotency_key_conflict',
    )

    // 6. Tool 3: budds_record_hint + stale revision conflict + idempotency replay & conflict
    const staleHintRes = await adapter.invoke(
      'budds_record_hint',
      {
        idempotencyKey: 'idem_hint_stale_0001',
        studySessionId: CONFORMANCE_FIXTURE_IDS.guidedSessionId,
        expectedSessionRevision: 1,
        hintTierCode: 'H1_question',
      },
      { nowMs: baseNowMs },
    )
    recordCheck(
      !staleHintRes.ok && staleHintRes.error.code === 'revision_conflict',
      lane,
      'record_hint_stale_session_revision_conflict',
      'budds_record_hint with stale expectedSessionRevision must fail closed with revision_conflict',
    )
    laneSnapshot.staleHintError = !staleHintRes.ok ? staleHintRes.error.code : 'unexpected_ok'

    const hintPayload = {
      idempotencyKey: 'idem_record_hint_001',
      studySessionId: CONFORMANCE_FIXTURE_IDS.guidedSessionId,
      expectedSessionRevision: savedDraft?.sessionRevision ?? 2,
      hintTierCode: 'H1_question' as const,
    }
    const recordedHint = await invokeAndValidateOutput('budds_record_hint', hintPayload, 'record_hint')
    if (recordedHint) {
      recordCheck(
        recordedHint.attemptMode === 'guided'
        && recordedHint.awardsMastery === false
        && recordedHint.sessionRevision === (savedDraft?.sessionRevision ?? 2) + 1,
        lane,
        'record_hint_guided_no_mastery',
        'budds_record_hint must return attemptMode=guided, awardsMastery=false, and monotonic sessionRevision',
      )
      laneSnapshot.recordedHint = normalizeForParityComparison(recordedHint, lane)
    }
    const hintReplay = await invokeAndValidateOutput('budds_record_hint', hintPayload, 'record_hint_replay')
    recordCheck(
      Boolean(hintReplay && hintReplay.idempotentReplay === true && hintReplay.sessionRevision === recordedHint?.sessionRevision),
      lane,
      'record_hint_idempotent_replay',
      'Replaying budds_record_hint must return idempotentReplay=true without double-incrementing sessionRevision',
    )
    const hintConflict = await adapter.invoke(
      'budds_record_hint',
      { ...hintPayload, hintTierCode: 'H2_strategy' },
      { nowMs: baseNowMs },
    )
    recordCheck(
      !hintConflict.ok && hintConflict.error.code === 'idempotency_key_conflict',
      lane,
      'record_hint_idempotency_conflict',
      'Conflicting budds_record_hint payload on reused idempotencyKey must return idempotency_key_conflict',
    )

    // 7. Tool 4: budds_submit_attempt — guided (no mastery), T2 (no mastery), T0 independent (mastery), idempotency replay & conflict
    const guidedSubmit = await invokeAndValidateOutput(
      'budds_submit_attempt',
      {
        idempotencyKey: 'idem_submit_guided_1',
        studySessionId: CONFORMANCE_FIXTURE_IDS.guidedSessionId,
        expectedSessionRevision: recordedHint?.sessionRevision ?? 3,
        expectedAssessmentRevision: 1,
        response: 'When n <= 1 return 1; otherwise return n * factorial(n - 1).',
        confidence: 4,
      },
      'submit_guided',
    )
    if (guidedSubmit) {
      recordCheck(
        guidedSubmit.attemptMode === 'guided' && guidedSubmit.awardsMastery === false && guidedSubmit.satisfiesT0Mastery === false,
        lane,
        'submit_guided_no_mastery',
        'Guided submission after recorded hint must never award mastery',
      )
      laneSnapshot.guidedSubmit = normalizeForParityComparison(guidedSubmit, lane)
    }

    const t2Submit = await invokeAndValidateOutput(
      'budds_submit_attempt',
      {
        idempotencyKey: 'idem_submit_t2_00001',
        studySessionId: CONFORMANCE_FIXTURE_IDS.t2PracticeSessionId,
        expectedSessionRevision: 1,
        expectedAssessmentRevision: 1,
        response: 'An inner join matches only overlapping keys like an intersection.',
        confidence: 5,
        provenanceBasis: 'T2',
      },
      'submit_t2_boundary',
    )
    if (t2Submit) {
      recordCheck(
        t2Submit.provenanceTier === 'T2'
        && t2Submit.awardsMastery === false
        && t2Submit.satisfiesT0Mastery === false
        && t2Submit.updatedMasteryRung !== 'independent'
        && t2Submit.updatedMasteryRung !== 'retained',
        lane,
        't2_non_mastery_boundary',
        'T2 provenance must strictly carry awardsMastery=false, satisfiesT0Mastery=false, and cannot satisfy T0 independent/retained mastery',
      )
      laneSnapshot.t2Submit = normalizeForParityComparison(t2Submit, lane)
    }

    // ADR-0006 / ADR-0009 provenance spoof check: caller claiming provenanceBasis="T0" on a T2 session
    // MUST NEVER upgrade provenanceTier to T0 or award mastery.
    const t2SpoofSubmit = await invokeAndValidateOutput(
      'budds_submit_attempt',
      {
        idempotencyKey: 'idem_submit_t2_spoof1',
        studySessionId: CONFORMANCE_FIXTURE_IDS.t2PracticeSessionId,
        expectedSessionRevision: t2Submit?.sessionRevision ?? 2,
        expectedAssessmentRevision: 1,
        response: 'Spoof attempt claiming T0 provenance on a T2 exploratory session.',
        confidence: 5,
        provenanceBasis: 'T0',
      },
      'submit_t2_provenance_spoof',
    )
    if (t2SpoofSubmit) {
      recordCheck(
        t2SpoofSubmit.provenanceTier === 'T2'
        && t2SpoofSubmit.awardsMastery === false
        && t2SpoofSubmit.satisfiesT0Mastery === false
        && t2SpoofSubmit.updatedMasteryRung !== 'independent'
        && t2SpoofSubmit.updatedMasteryRung !== 'retained',
        lane,
        't2_provenance_spoof_rejected',
        'Submitting provenanceBasis="T0" on a T2 session must stay provenanceTier="T2" with awardsMastery=false and satisfiesT0Mastery=false',
      )
      laneSnapshot.t2SpoofSubmit = normalizeForParityComparison(t2SpoofSubmit, lane)
    }

    // Stale expectedSessionRevision & expectedAssessmentRevision on budds_submit_attempt -> revision_conflict
    const staleSubmitSessionRev = await adapter.invoke(
      'budds_submit_attempt',
      {
        idempotencyKey: 'idem_subm_stale_srev1',
        studySessionId: CONFORMANCE_FIXTURE_IDS.independentSessionId,
        expectedSessionRevision: 99,
        expectedAssessmentRevision: 1,
        response: 'Attempt with stale expectedSessionRevision.',
        confidence: 4,
      },
      { nowMs: baseNowMs },
    )
    recordCheck(
      !staleSubmitSessionRev.ok && staleSubmitSessionRev.error.code === 'revision_conflict',
      lane,
      'submit_stale_session_revision_conflict',
      'budds_submit_attempt with stale expectedSessionRevision must fail closed with revision_conflict',
    )
    laneSnapshot.staleSubmitSessionRevError = !staleSubmitSessionRev.ok ? staleSubmitSessionRev.error.code : 'unexpected_ok'

    const staleSubmitAssessRev = await adapter.invoke(
      'budds_submit_attempt',
      {
        idempotencyKey: 'idem_subm_stale_arev1',
        studySessionId: CONFORMANCE_FIXTURE_IDS.independentSessionId,
        expectedSessionRevision: 1,
        expectedAssessmentRevision: 99,
        response: 'Attempt with stale expectedAssessmentRevision.',
        confidence: 4,
      },
      { nowMs: baseNowMs },
    )
    recordCheck(
      !staleSubmitAssessRev.ok && staleSubmitAssessRev.error.code === 'revision_conflict',
      lane,
      'submit_stale_assessment_revision_conflict',
      'budds_submit_attempt with stale expectedAssessmentRevision must fail closed with revision_conflict',
    )
    laneSnapshot.staleSubmitAssessRevError = !staleSubmitAssessRev.ok ? staleSubmitAssessRev.error.code : 'unexpected_ok'

    const indepPayload = {
      idempotencyKey: 'idem_submit_indep_01',
      studySessionId: CONFORMANCE_FIXTURE_IDS.independentSessionId,
      expectedSessionRevision: 1,
      expectedAssessmentRevision: 1,
      response: 'Base case n <= 1 terminates the stack and returns 1.',
      confidence: 5,
      provenanceBasis: 'T0' as const,
    }
    const indepSubmit = await invokeAndValidateOutput('budds_submit_attempt', indepPayload, 'submit_t0_independent')
    if (indepSubmit) {
      recordCheck(
        indepSubmit.provenanceTier === 'T0' && indepSubmit.attemptMode === 'independent' && indepSubmit.awardsMastery === true,
        lane,
        'submit_t0_independent_mastery',
        'Unassisted T0 attempt must record independent mastery',
      )
      laneSnapshot.indepSubmit = normalizeForParityComparison(indepSubmit, lane)
    }
    const indepReplay = await invokeAndValidateOutput('budds_submit_attempt', indepPayload, 'submit_idempotent_replay')
    recordCheck(
      Boolean(indepReplay && indepReplay.idempotentReplay === true && indepReplay.sessionRevision === indepSubmit?.sessionRevision),
      lane,
      'submit_idempotent_replay',
      'Replaying budds_submit_attempt must return idempotentReplay=true with identical sessionRevision',
    )
    const indepConflict = await adapter.invoke(
      'budds_submit_attempt',
      { ...indepPayload, response: 'Different conflicting answer body' },
      { nowMs: baseNowMs },
    )
    recordCheck(
      !indepConflict.ok && indepConflict.error.code === 'idempotency_key_conflict',
      lane,
      'submit_idempotency_conflict',
      'Conflicting budds_submit_attempt payload on reused idempotencyKey must return idempotency_key_conflict',
    )

    // Scoped localLabSummary check (budds_bridge only; zero raw unrelated files)
    const rawFileLabRes = await adapter.invoke(
      'budds_submit_attempt',
      {
        idempotencyKey: 'idem_submit_lab_bad1',
        studySessionId: CONFORMANCE_FIXTURE_IDS.independentSessionId,
        expectedSessionRevision: indepSubmit?.sessionRevision ?? 2,
        expectedAssessmentRevision: 1,
        response: 'Lab pass with illegal raw file attachment.',
        confidence: 4,
        localLabSummary: {
          ...CONFORMANCE_VALID_LOCAL_LAB_SUMMARY,
          rawSourceFiles: [{ path: '/etc/passwd', content: 'secret' }],
        },
      },
      { nowMs: baseNowMs },
    )
    recordCheck(
      !rawFileLabRes.ok && rawFileLabRes.error.code === 'invalid_input',
      lane,
      'local_lab_rejects_raw_files',
      'localLabSummary must reject raw file attachments via .strict()',
    )

    const signedLabRes = await adapter.invoke(
      'budds_submit_attempt',
      {
        idempotencyKey: 'idem_submit_lab_ok01',
        studySessionId: CONFORMANCE_FIXTURE_IDS.independentSessionId,
        expectedSessionRevision: indepSubmit?.sessionRevision ?? 2,
        expectedAssessmentRevision: 1,
        response: 'All 6 unit tests pass and base case terminates recursion.',
        confidence: 5,
        provenanceBasis: 'T0',
        localLabSummary: CONFORMANCE_VALID_LOCAL_LAB_SUMMARY,
      },
      { nowMs: baseNowMs },
    )
    if (lane === 'budds_bridge') {
      recordCheck(
        signedLabRes.ok,
        lane,
        'budds_bridge_accepts_signed_local_lab',
        `Lane budds_bridge must accept valid signed localLabSummary, got: ${!signedLabRes.ok ? signedLabRes.error.code : 'ok'}`,
      )
      if (signedLabRes.ok) {
        const checked = validateHarnessMcpToolOutput('budds_submit_attempt', signedLabRes.data, { canaries })
        recordCheck(checked.ok, lane, 'budds_bridge_lab_output_valid', checked.ok ? 'ok' : checked.error.message)
      }
    }
    else {
      recordCheck(
        !signedLabRes.ok && signedLabRes.error.code === 'local_lab_lane_unsupported',
        lane,
        'non_bridge_rejects_local_lab',
        `Non-bridge lane ${lane} must reject localLabSummary with local_lab_lane_unsupported`,
      )
    }

    // 8. Tool 5: budds_log_misconception (advisory Layer 2 only + idempotency)
    const miscPayload = {
      idempotencyKey: 'idem_log_misc_000001',
      studySessionId: CONFORMANCE_FIXTURE_IDS.guidedSessionId,
      conceptId: CONFORMANCE_FIXTURE_IDS.conceptId,
      pattern: 'Confuses recursive step with loop counter',
      triggerContext: 'Attempted to mutate shared index during recursion.',
    }
    const loggedMisc = await invokeAndValidateOutput('budds_log_misconception', miscPayload, 'log_misconception')
    if (loggedMisc) {
      recordCheck(
        loggedMisc.layer === 'support_advisory'
        && loggedMisc.awardsMastery === false
        && loggedMisc.mutatesKnowledgeLayer === false,
        lane,
        'log_misconception_advisory_only',
        'budds_log_misconception must be advisory-only with awardsMastery=false and mutatesKnowledgeLayer=false',
      )
      laneSnapshot.loggedMisc = normalizeForParityComparison(loggedMisc, lane)
    }
    const miscReplay = await invokeAndValidateOutput('budds_log_misconception', miscPayload, 'log_misconception_replay')
    recordCheck(
      Boolean(miscReplay && miscReplay.idempotentReplay === true),
      lane,
      'log_misconception_idempotent_replay',
      'Replaying budds_log_misconception must return idempotentReplay=true',
    )
    const miscConflict = await adapter.invoke(
      'budds_log_misconception',
      { ...miscPayload, pattern: 'Conflicting misconception pattern' },
      { nowMs: baseNowMs },
    )
    recordCheck(
      !miscConflict.ok && miscConflict.error.code === 'idempotency_key_conflict',
      lane,
      'log_misconception_idempotency_conflict',
      'Conflicting budds_log_misconception payload on reused idempotencyKey must return idempotency_key_conflict',
    )

    // 9. Tool 7: budds_manage_subject two-step confirmation-token fail-closed enforcement
    const confirmWithoutToken = await adapter.invoke(
      'budds_manage_subject',
      {
        idempotencyKey: 'idem_subj_notok_0001',
        stage: 'confirm',
        action: 'pause',
        learningVoidId: CONFORMANCE_FIXTURE_IDS.learningVoidId,
      },
      { nowMs: baseNowMs },
    )
    recordCheck(
      !confirmWithoutToken.ok && confirmWithoutToken.error.code === 'confirmation_token_required',
      lane,
      'manage_subject_confirm_requires_token',
      'budds_manage_subject stage="confirm" without confirmationToken must fail closed with confirmation_token_required',
    )

    const confirmEmptyToken = await adapter.invoke(
      'budds_manage_subject',
      {
        idempotencyKey: 'idem_subj_empty_0001',
        stage: 'confirm',
        action: 'pause',
        learningVoidId: CONFORMANCE_FIXTURE_IDS.learningVoidId,
        confirmationToken: '',
      },
      { nowMs: baseNowMs },
    )
    recordCheck(
      !confirmEmptyToken.ok && confirmEmptyToken.error.code === 'confirmation_token_required',
      lane,
      'manage_subject_confirm_rejects_empty_token',
      'budds_manage_subject stage="confirm" with empty confirmationToken must fail closed with confirmation_token_required',
    )

    const confirmForgedToken = await adapter.invoke(
      'budds_manage_subject',
      {
        idempotencyKey: 'idem_subj_forged_001',
        stage: 'confirm',
        action: 'pause',
        learningVoidId: CONFORMANCE_FIXTURE_IDS.learningVoidId,
        confirmationToken: 'cnf_forged_unknown_token_123456',
      },
      { nowMs: baseNowMs },
    )
    recordCheck(
      !confirmForgedToken.ok && confirmForgedToken.error.code === 'confirmation_token_invalid',
      lane,
      'manage_subject_confirm_rejects_forged_token',
      'budds_manage_subject stage="confirm" with unknown token must fail closed with confirmation_token_invalid',
    )

    const proposedPause = await invokeAndValidateOutput(
      'budds_manage_subject',
      {
        idempotencyKey: 'idem_subj_propose_01',
        stage: 'propose',
        action: 'pause',
        learningVoidId: CONFORMANCE_FIXTURE_IDS.learningVoidId,
      },
      'manage_subject_propose_pause',
    )
    if (proposedPause && proposedPause.stage === 'propose') {
      recordCheck(
        proposedPause.mutated === false && proposedPause.expiresAt > baseNowMs,
        lane,
        'manage_subject_propose_non_mutating',
        'budds_manage_subject stage="propose" must return mutated=false and future expiresAt',
      )
      laneSnapshot.proposedPause = normalizeForParityComparison(proposedPause, lane)

      // Mismatched action with valid token -> fail closed
      const mismatchedAction = await adapter.invoke(
        'budds_manage_subject',
        {
          idempotencyKey: 'idem_subj_mismatch_1',
          stage: 'confirm',
          action: 'archive',
          learningVoidId: CONFORMANCE_FIXTURE_IDS.learningVoidId,
          confirmationToken: proposedPause.confirmationToken,
        },
        { nowMs: baseNowMs },
      )
      recordCheck(
        !mismatchedAction.ok && mismatchedAction.error.code === 'confirmation_token_invalid',
        lane,
        'manage_subject_rejects_mismatched_token',
        'budds_manage_subject stage="confirm" must reject a token minted for a different action',
      )

      // Expired token -> fail closed
      const expiredConfirm = await adapter.invoke(
        'budds_manage_subject',
        {
          idempotencyKey: 'idem_subj_expired_01',
          stage: 'confirm',
          action: 'pause',
          learningVoidId: CONFORMANCE_FIXTURE_IDS.learningVoidId,
          confirmationToken: proposedPause.confirmationToken,
        },
        { nowMs: proposedPause.expiresAt + 1_000 },
      )
      recordCheck(
        !expiredConfirm.ok && expiredConfirm.error.code === 'confirmation_token_expired',
        lane,
        'manage_subject_rejects_expired_token',
        'budds_manage_subject stage="confirm" must fail closed with confirmation_token_expired after expiresAt',
      )

      // Valid confirm before expiry + idempotency replay & conflict
      const confirmPayload = {
        idempotencyKey: 'idem_subj_confirm_01',
        stage: 'confirm' as const,
        action: 'pause' as const,
        learningVoidId: CONFORMANCE_FIXTURE_IDS.learningVoidId,
        confirmationToken: proposedPause.confirmationToken,
      }
      const confirmedPause = await invokeAndValidateOutput('budds_manage_subject', confirmPayload, 'manage_subject_confirm_pause')
      if (confirmedPause && confirmedPause.stage === 'confirm') {
        recordCheck(
          confirmedPause.mutated === true && confirmedPause.resultingLifecycle === 'paused',
          lane,
          'manage_subject_confirm_mutates',
          'Valid budds_manage_subject confirm must set mutated=true and resultingLifecycle=paused',
        )
        laneSnapshot.confirmedPause = normalizeForParityComparison(confirmedPause, lane)
      }
      const confirmReplay = await invokeAndValidateOutput('budds_manage_subject', confirmPayload, 'manage_subject_confirm_replay')
      recordCheck(
        Boolean(confirmReplay && confirmReplay.stage === 'confirm' && confirmReplay.idempotentReplay === true),
        lane,
        'manage_subject_idempotent_replay',
        'Replaying budds_manage_subject confirm must return idempotentReplay=true',
      )
      const confirmConflict = await adapter.invoke(
        'budds_manage_subject',
        { ...confirmPayload, action: 'resume' },
        { nowMs: baseNowMs },
      )
      recordCheck(
        !confirmConflict.ok && confirmConflict.error.code === 'idempotency_key_conflict',
        lane,
        'manage_subject_idempotency_conflict',
        'Conflicting budds_manage_subject payload on reused idempotencyKey must return idempotency_key_conflict',
      )

      // Single-use confirmationToken consumption: replaying the consumed token with a fresh idempotencyKey must fail closed
      const consumedTokenReplay = await adapter.invoke(
        'budds_manage_subject',
        {
          ...confirmPayload,
          idempotencyKey: 'idem_subj_reused_tok1',
        },
        { nowMs: baseNowMs },
      )
      recordCheck(
        !consumedTokenReplay.ok && consumedTokenReplay.error.code === 'confirmation_token_invalid',
        lane,
        'manage_subject_token_single_use',
        'Replaying a consumed confirmationToken with a fresh idempotencyKey must fail closed with confirmation_token_invalid',
      )
      laneSnapshot.consumedTokenError = !consumedTokenReplay.ok ? consumedTokenReplay.error.code : 'unexpected_ok'
    }

    // 10. Tool 8: budds_reflow_week preview/accept + revision pinning + idempotency
    const acceptWithoutPreview = await adapter.invoke(
      'budds_reflow_week',
      { mode: 'accept', idempotencyKey: 'idem_reflow_noprev_1' },
      { nowMs: baseNowMs },
    )
    recordCheck(
      !acceptWithoutPreview.ok && acceptWithoutPreview.error.code === 'invalid_input',
      lane,
      'reflow_accept_requires_preview_revision',
      'budds_reflow_week mode="accept" without previewRevision must fail closed with invalid_input',
    )

    const reflowPreview = await invokeAndValidateOutput(
      'budds_reflow_week',
      { mode: 'preview', weekStartLocalDate: CONFORMANCE_FIXTURE_IDS.weekStartLocalDate },
      'reflow_preview',
    )
    if (reflowPreview && reflowPreview.mode === 'preview') {
      recordCheck(
        reflowPreview.committed === false && reflowPreview.calendarProjectionUpdated === false,
        lane,
        'reflow_preview_non_mutating',
        'budds_reflow_week mode="preview" must return committed=false and calendarProjectionUpdated=false',
      )
      laneSnapshot.reflowPreview = normalizeForParityComparison(reflowPreview, lane)

      const staleAccept = await adapter.invoke(
        'budds_reflow_week',
        {
          mode: 'accept',
          idempotencyKey: 'idem_reflow_stale_01',
          previewRevision: reflowPreview.previewRevision + 99,
          weekStartLocalDate: CONFORMANCE_FIXTURE_IDS.weekStartLocalDate,
        },
        { nowMs: baseNowMs },
      )
      recordCheck(
        !staleAccept.ok && staleAccept.error.code === 'preview_revision_mismatch',
        lane,
        'reflow_accept_rejects_stale_preview_revision',
        'budds_reflow_week mode="accept" with mismatched previewRevision must fail closed with preview_revision_mismatch',
      )

      const mismatchedWeekAccept = await adapter.invoke(
        'budds_reflow_week',
        {
          mode: 'accept',
          idempotencyKey: 'idem_00000017',
          previewRevision: reflowPreview.previewRevision,
          weekStartLocalDate: '2026-12-21',
        },
        { nowMs: baseNowMs },
      )
      recordCheck(
        !mismatchedWeekAccept.ok && mismatchedWeekAccept.error.code === 'preview_revision_mismatch',
        lane,
        'reflow_accept_rejects_mismatched_week',
        'budds_reflow_week mode="accept" with a different weekStartLocalDate than the stored preview must fail closed with preview_revision_mismatch',
      )
      laneSnapshot.reflowMismatchedWeekError = !mismatchedWeekAccept.ok ? mismatchedWeekAccept.error.code : 'unexpected_ok'

      const acceptPayload = {
        mode: 'accept' as const,
        idempotencyKey: 'idem_reflow_accept_1',
        previewRevision: reflowPreview.previewRevision,
        weekStartLocalDate: CONFORMANCE_FIXTURE_IDS.weekStartLocalDate,
      }
      const reflowAccepted = await invokeAndValidateOutput('budds_reflow_week', acceptPayload, 'reflow_accept')
      if (reflowAccepted && reflowAccepted.mode === 'accept') {
        recordCheck(
          reflowAccepted.committed === true
          && reflowAccepted.acceptedPreviewRevision === reflowPreview.previewRevision
          && reflowAccepted.appliedChangeCount === reflowPreview.changes.length,
          lane,
          'reflow_accept_commits_preview',
          'budds_reflow_week mode="accept" must commit the exact previewRevision',
        )
        laneSnapshot.reflowAccepted = normalizeForParityComparison(reflowAccepted, lane)
      }
      const acceptReplay = await invokeAndValidateOutput('budds_reflow_week', acceptPayload, 'reflow_accept_replay')
      recordCheck(
        Boolean(acceptReplay && acceptReplay.mode === 'accept' && acceptReplay.idempotentReplay === true),
        lane,
        'reflow_accept_idempotent_replay',
        'Replaying budds_reflow_week accept must return idempotentReplay=true',
      )
      const acceptConflict = await adapter.invoke(
        'budds_reflow_week',
        { ...acceptPayload, reason: 'Conflicting reason payload' },
        { nowMs: baseNowMs },
      )
      recordCheck(
        !acceptConflict.ok && acceptConflict.error.code === 'idempotency_key_conflict',
        lane,
        'reflow_accept_idempotency_conflict',
        'Conflicting budds_reflow_week accept payload on reused idempotencyKey must return idempotency_key_conflict',
      )
    }

    normalizedLaneSnapshots.set(lane, laneSnapshot)
  }

  // 11. Exact 4-lane contract equivalence across web_open_weight, budds_bridge, remote_mcp, byok_openrouter
  const baselineSnapshot = normalizedLaneSnapshots.get('web_open_weight')
  if (baselineSnapshot) {
    const baselineSerialized = canonicalStableStringify(baselineSnapshot)
    for (const lane of BUDDS_HARNESS_LANES) {
      if (lane === 'web_open_weight') continue
      const candidateSnapshot = normalizedLaneSnapshots.get(lane)
      recordCheck(
        candidateSnapshot !== undefined && canonicalStableStringify(candidateSnapshot) === baselineSerialized,
        'cross_lane',
        `four_lane_equivalence_${lane}`,
        `Lane "${lane}" diverged from canonical web_open_weight contract snapshot`,
      )
    }
  }

  return {
    passed: failures.length === 0,
    contractVersion: BUDDS_HARNESS_MCP_CONTRACT_VERSION,
    checkedLanes: [...BUDDS_HARNESS_LANES],
    checkedTools: [...BUDDS_HARNESS_MCP_TOOLS],
    checksRun,
    failures,
  }
}
