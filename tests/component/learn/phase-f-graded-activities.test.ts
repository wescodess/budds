import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { computed, defineComponent, h, markRaw, nextTick, ref } from 'vue'
import { mount } from '@vue/test-utils'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import { CONVEX_INJECTION_KEY } from '@convex-vue/core'
import { getFunctionName } from 'convex/server'
import ts from 'typescript'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  acceptMasterySubmissionSchema,
  assessmentReferenceSchema,
  grantAssessmentDeliverySchema,
  responseStateSchema,
  scoreMasterySubmissionSchema,
} from '~~/convex/lib/learnV2PublicContract'
import {
  LEARN_V2_ASSESSMENT_DISCLOSURE_VERSION,
  LEARN_V2_POST_SEAL_TEACHING_VERSION,
  learnPostSealTeachingReferenceSchema,
} from '#shared/learn-v2-assessment-disclosure'
import { LEARN_V2_ASSESSMENT_CAPABILITIES_VERSION } from '#shared/learn-v2-delayed-check'
import {
  LEARN_V2_RESPONSE_CONTRACT_VERSION,
  learnAcceptResponseRequestSchema,
} from '#shared/learn-v2-responses'
import {
  LEARN_PHASE_F_GRADED_ACTIVITY_ENTRY_ENABLED,
  PhaseFGradedActivityEntry as TreeShakenEntry,
} from '~/lib/learn-phase-f-graded-activity-entry'
import PhaseFGradedActivityEntry from '~/components/learn-v2/graded-activities/PhaseFGradedActivityEntry.vue'
import type { LearnPhaseFGradedActivityClient } from '~/composables/useLearnPhaseFGradedActivity'
import {
  LEARN_PHASE_F_LOCAL_DRAFT_PREFIX,
  LEARN_PHASE_F_PUBLIC_API_VERSION,
  buildAcceptResponseRequest,
  buildAssessmentReferenceRequest,
  buildGrantAssessmentDeliveryRequest,
  buildLocalDraftStorageKey,
  buildPostSealCitationRequest,
  buildPostSealTeachingRequest,
  buildResponseStateRequest,
  buildScoreSubmissionRequest,
  clearAllPhaseFLocalDrafts,
  clearPhaseFLocalDraft,
  clearPhaseFLocalDraftsForOpportunity,
  containsLearnStandard20Leak,
  createDeterministicPhaseFScoreKey,
  createPhaseFAbortError,
  createPhaseFIdempotencyKey,
  isPhaseFAbortError,
  parseDeclaredStimulus,
  projectDeliveredAssessmentDto,
  projectPostSealCitationSourceDto,
  projectPostSealTeachingDto,
  projectResponseStateDto,
  readPhaseFLocalDraft,
  scanClientStateForStandard20Leaks,
  validatePhaseFKeyedSelection,
  validatePhaseFNumericInput,
  writePhaseFLocalDraft,
  type PhaseFServerOptionInput,
} from '~/utils/learn-phase-f-graded-activity'

const todayRouteState = vi.hoisted(() => ({
  active: false,
  allowed: true,
  checkingAccess: false,
  todayData: null as unknown,
}))
const todayRouteAllowedRef = ref(true)
const todayRouteCheckingRef = ref(false)
const todayRouteDataRef = ref<unknown>(null)

mockNuxtImport('useLearnV2Access', () => () => ({
  allowed: computed(() => todayRouteState.active ? todayRouteAllowedRef.value : false),
  checkingAccess: computed(() => todayRouteState.active ? todayRouteCheckingRef.value : false),
  treatmentContract: ref(null),
}))

mockNuxtImport('useConvexQuery', () => () => ({
  data: computed(() => todayRouteState.active ? todayRouteDataRef.value : null),
  pending: ref(false),
  status: ref('success'),
}))

mockNuxtImport('useConvexMutation', () => () => ({
  mutate: vi.fn(async () => ({})),
}))

const REPO_ROOT = resolve(import.meta.dirname, '../../..')
const OPP_ID = 'opp_phase_f_001'
const GRANT_ID = 'exp_grant_phase_f_001'
const SUBMISSION_ID = 'resp_phase_f_001'
const PROMPT_DIGEST = `sha256:${'a'.repeat(64)}`
const ACCEPTED_AT = Date.UTC(2026, 11, 15, 10, 42, 0)
const COMMITTED_AT = Date.UTC(2026, 11, 15, 10, 42, 5)

const SERVER_KEYED_OPTIONS: readonly PhaseFServerOptionInput[] = [
  { optionId: 'opt_srv_alpha_01', text: 'Heat raises collision frequency for both, while at 80 °C Enzyme B loses its folded active site.' },
  { optionId: 'opt_srv_beta_02', text: 'Enzyme B consumes all available substrate at 40 °C before the 80 °C interval starts.' },
  { optionId: 'opt_srv_gamma_03', text: 'At 80 °C, covalent peptide bonds in Enzyme B split apart immediately into amino acids.' },
  { optionId: 'opt_srv_delta_04', text: 'Higher temperature raises water viscosity around Enzyme B and stops diffusion.' },
]

const KEYED_STIMULUS = [
  'Two enzymes are tested in parallel at 40 °C and 80 °C with excess substrate.',
  'Temperatures tested: 40 °C and 80 °C (excess substrate)',
  'Enzyme A (hot-spring bacterium): Active range up to 85 °C',
  'Enzyme B (human liver): Active range near 37 °C',
].join('\n')

const NUMERIC_TABLE_STIMULUS = [
  'During a steady-state enzyme assay with saturating substrate, product concentration rises linearly.',
  '| Timepoint | Concentration | Condition |',
  '| --- | --- | --- |',
  '| t = 0 min | 14.0 mmol/L | Linear start |',
  '| t = 6 min | 38.0 mmol/L | Linear end |',
].join('\n')

function makeAvailableState(overrides: Record<string, unknown> = {}) {
  return {
    version: LEARN_PHASE_F_PUBLIC_API_VERSION,
    status: 'available',
    assessmentOpportunityId: OPP_ID,
    revision: 2,
    phase: 'test_open',
    submissionId: null,
    capabilities: {
      version: LEARN_V2_ASSESSMENT_CAPABILITIES_VERSION,
      status: 'available',
      canDeliver: false,
      canSubmit: true,
      canRequestAssistance: false,
      canTeachSeparateCase: false,
      canReadFeedback: false,
      reasonCodes: [],
    },
    ...overrides,
  }
}

function makeDeliveredKeyed(overrides: Record<string, unknown> = {}) {
  return {
    status: 'delivered',
    version: LEARN_V2_ASSESSMENT_DISCLOSURE_VERSION,
    assessmentOpportunityId: OPP_ID,
    deliveryGrantId: GRANT_ID,
    identity: {
      kind: 'measurement',
      itemId: 'item_phase_f_001',
      itemRevision: 1,
      promptDigest: PROMPT_DIGEST,
    },
    phase: 'test_open',
    prompt: 'When the assay moves from 40 °C to 80 °C, which explanation accounts for Enzyme A speeding up while Enzyme B drops near zero?',
    declaredStimulus: KEYED_STIMULUS,
    instructions: 'Select the best explanation from the delivered options.',
    responseSpec: {
      kind: 'keyed',
      version: 'response.v1',
      maxSelections: 1,
    },
    ...overrides,
  }
}

function makeDeliveredNumeric(overrides: Record<string, unknown> = {}) {
  return {
    status: 'delivered',
    version: LEARN_V2_ASSESSMENT_DISCLOSURE_VERSION,
    assessmentOpportunityId: OPP_ID,
    deliveryGrantId: GRANT_ID,
    identity: {
      kind: 'measurement',
      itemId: 'item_phase_f_num_001',
      itemRevision: 1,
      promptDigest: PROMPT_DIGEST,
    },
    phase: 'test_open',
    prompt: 'Calculate the average reaction rate over this 6-minute interval.',
    declaredStimulus: NUMERIC_TABLE_STIMULUS,
    instructions: 'Enter the finite numeric rate in the declared unit.',
    responseSpec: {
      kind: 'numeric',
      version: 'response.v1',
      unit: 'mmol/L per min',
    },
    ...overrides,
  }
}

function makeResponseState(overrides: Record<string, unknown> = {}) {
  return {
    version: LEARN_PHASE_F_PUBLIC_API_VERSION,
    status: 'available',
    target: { assessmentOpportunityId: OPP_ID },
    revision: 3,
    state: 'accepted',
    work: {
      version: LEARN_V2_ASSESSMENT_DISCLOSURE_VERSION,
      submissionId: SUBMISSION_ID,
      acceptedAt: ACCEPTED_AT,
      assistanceSnapshot: {
        policyVersion: 'learn-v2.assistance.session-wide.v1',
        state: 'unassisted',
        assistanceRevision: 0,
        substantiveHintUsedAt: null,
        answerRevealedAt: null,
        priorExposure: 'prospectively_unexposed',
        outsideHelp: 'not_reported',
        pasteObserved: false,
        focusLossObserved: false,
        instrumentationVersion: 'learn-v2.instrumentation.v1',
        instrumentationProvenance: 'today.v1',
      },
      validitySnapshot: {
        policyVersion: 'learn-v2.assessment-validity.v1',
        status: 'valid',
        measurementEligible: true,
        masteryEligible: true,
        exclusionReasons: [],
      },
      currentEligibility: 'eligible',
      body: {
        bodyAvailability: 'available',
        payload: { kind: 'keyed', keys: ['opt_srv_alpha_01'] },
      },
      result: {
        attemptId: 'attempt_001',
        scorePercent: 100,
        thresholdPercent: 80,
        scoreCommittedAt: COMMITTED_AT,
        feedbackCodes: ['pass'],
      },
    },
    ...overrides,
  }
}

function makePostSealTeaching(overrides: Record<string, unknown> = {}) {
  return {
    version: LEARN_V2_POST_SEAL_TEACHING_VERSION,
    status: 'available',
    assessmentOpportunityId: OPP_ID,
    feedback: {
      tier: 'T0',
      text: 'Your response connects rising thermal energy to faster catalysis while noting active-site unfolding above thermal limits.',
      citations: [
        { sourceRef: 'src_bio_notes_1', label: 'Biology notes: Enzymes and temperature' },
      ],
    },
    lesson: null,
    practice: null,
    availability: {
      feedback: 'available',
      practice: { status: 'not_opened' },
      help: null,
    },
    ...overrides,
  }
}

function makeCitationSource(overrides: Record<string, unknown> = {}) {
  return {
    version: LEARN_V2_POST_SEAL_TEACHING_VERSION,
    status: 'available',
    evidence: {
      kind: 'factual',
      activityId: 'act_001',
      eligibility: 'historical',
      readOnly: true,
      integrityState: 'accepted',
      claims: [
        {
          claimId: 'claim_1',
          claimText: 'Within an enzyme active thermal range, warming raises collision frequency; past the upper limit non-covalent active-site bonds break.',
          claimStatus: 'unknown',
          integrityState: 'accepted',
          source: {
            origin: 'folder_document',
            locator: 'Biology notes, Section 4.2',
            sourceSnapshotId: 'snap_1',
            sourceSnapshotRevision: 1,
            sourceRecordRevision: 1,
          },
        },
      ],
    },
    ...overrides,
  }
}

function createMockClient(overrides: Partial<LearnPhaseFGradedActivityClient> = {}): LearnPhaseFGradedActivityClient {
  return {
    grantAssessmentDelivery: vi.fn(async () => ({
      version: LEARN_PHASE_F_PUBLIC_API_VERSION,
      status: 'granted',
      assessmentOpportunityId: OPP_ID,
      deliveryGrantId: GRANT_ID,
      revision: 2,
      phase: 'test_open',
    })),
    getAssessmentState: vi.fn(async () => makeAvailableState()),
    getAssessment: vi.fn(async () => makeDeliveredKeyed()),
    acceptResponse: vi.fn(async () => ({
      kind: 'accepted',
      version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
      target: { assessmentOpportunityId: OPP_ID },
      submissionId: SUBMISSION_ID,
      acceptedAt: ACCEPTED_AT,
      revision: 3,
      phase: 'submitted_sealed',
      bodyAvailability: 'available',
    })),
    scoreSubmission: vi.fn(async () => ({
      version: LEARN_PHASE_F_PUBLIC_API_VERSION,
      status: 'scored',
      submissionId: SUBMISSION_ID,
      result: {
        attemptId: 'attempt_001',
        scorePercent: 100,
        thresholdPercent: 80,
        scoreCommittedAt: COMMITTED_AT,
        feedbackCodes: ['pass'],
      },
    })),
    getResponseState: vi.fn(async () => makeResponseState()),
    getPostSealTeaching: vi.fn(async () => makePostSealTeaching()),
    getPostSealCitationSource: vi.fn(async () => makeCitationSource()),
    ...overrides,
  }
}

async function flushAsync(turns = 6): Promise<void> {
  for (let i = 0; i < turns; i++) {
    await Promise.resolve()
    await nextTick()
  }
}

describe('M4-06 Phase F First Graded Activities UI (Two-Column Study Bench)', () => {
  beforeEach(() => {
    window.sessionStorage.clear()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  describe('static safety, default-off seam, and client-to-validator contracts (G-02, G-03, G-07, G-08)', () => {
    it('keeps the tree-shakable entry seam strictly off by default (G-07)', () => {
      expect(LEARN_PHASE_F_GRADED_ACTIVITY_ENTRY_ENABLED).toBe(false)
      expect(TreeShakenEntry).toBeNull()
    })

    it('declares ZERO optional boolean props, ZERO <style> blocks, ZERO raw hex, and ZERO 100vh/100dvh traps across all Phase F Vue components (G-08)', () => {
      const dir = resolve(REPO_ROOT, 'app/components/learn-v2/graded-activities')
      const vueFiles = readdirSync(dir).filter(f => f.endsWith('.vue')).sort()
      expect(vueFiles.length).toBeGreaterThanOrEqual(6)

      for (const fileName of vueFiles) {
        const fullPath = resolve(dir, fileName)
        const source = readFileSync(fullPath, 'utf8')

        expect(source, `${fileName} must not contain <style>`).not.toMatch(/<style[\s>]/i)
        expect(source, `${fileName} must not use 100vh/100dvh/h-screen/min-h-screen`).not.toMatch(/\b(?:100d?vh|h-screen|min-h-screen)\b/)
        expect(source, `${fileName} must not contain raw hex tokens`).not.toMatch(/-\[#[0-9a-f]{3,8}\]/i)

        const scriptMatch = source.match(/<script\b[^>]*>([\s\S]*?)<\/script>/u)
        expect(scriptMatch, `${fileName} must have a <script> block`).not.toBeNull()
        const ast = ts.createSourceFile(fullPath, scriptMatch![1]!, ts.ScriptTarget.Latest, true)

        const inspectNode = (node: ts.Node) => {
          if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'defineProps') {
            const typeArg = node.typeArguments?.[0]
            if (typeArg && ts.isTypeLiteralNode(typeArg)) {
              for (const member of typeArg.members) {
                if (ts.isPropertySignature(member) && member.questionToken && member.type) {
                  const typeText = member.type.getText(ast)
                  expect(
                    /\bboolean\b/.test(typeText),
                    `${fileName} prop "${member.name.getText(ast)}" must not be an optional boolean (G-08)`,
                  ).toBe(false)
                }
              }
            }
          }
          ts.forEachChild(node, inspectNode)
        }
        inspectNode(ast)
      }
    })

    it('constructs AbortError with exact name === "AbortError" (G-08)', () => {
      const err = createPhaseFAbortError()
      expect(err).toBeInstanceOf(DOMException)
      expect(err.name).toBe('AbortError')
      expect(isPhaseFAbortError(err)).toBe(true)
      expect(isPhaseFAbortError(new DOMException('AbortError'))).toBe(false)
    })

    it('validates every client request builder directly against real shared server schemas (G-02)', () => {
      const key = createPhaseFIdempotencyKey('phase-f-contract')

      const refReq = buildAssessmentReferenceRequest(OPP_ID)
      expect(refReq.ok).toBe(true)
      if (refReq.ok) expect(assessmentReferenceSchema.safeParse(refReq.request).success).toBe(true)

      const grantReq = buildGrantAssessmentDeliveryRequest({
        assessmentOpportunityId: OPP_ID,
        expectedRevision: 1,
        idempotencyKey: key,
      })
      expect(grantReq.ok).toBe(true)
      if (grantReq.ok) expect(grantAssessmentDeliverySchema.safeParse(grantReq.request).success).toBe(true)

      const respStateReq = buildResponseStateRequest({ assessmentOpportunityId: OPP_ID as never })
      expect(respStateReq.ok).toBe(true)
      if (respStateReq.ok) expect(responseStateSchema.safeParse(respStateReq.request).success).toBe(true)

      const keyedAccept = buildAcceptResponseRequest({
        target: { assessmentOpportunityId: OPP_ID as never },
        expectedRevision: 2,
        idempotencyKey: key,
        payload: { kind: 'keyed', keys: ['opt_srv_alpha_01'] },
      })
      expect(keyedAccept.ok).toBe(true)
      if (keyedAccept.ok) {
        expect(learnAcceptResponseRequestSchema.safeParse(keyedAccept.request).success).toBe(true)
        expect(acceptMasterySubmissionSchema.safeParse({ submission: keyedAccept.request }).success).toBe(true)
      }

      const numericAccept = buildAcceptResponseRequest({
        target: { responseSlotId: 'slot_phase_f_001' as never },
        expectedRevision: 2,
        idempotencyKey: key,
        payload: { kind: 'numeric', value: 4, unit: 'mmol/L per min' },
      })
      expect(numericAccept.ok).toBe(true)
      if (numericAccept.ok) {
        expect(learnAcceptResponseRequestSchema.safeParse(numericAccept.request).success).toBe(true)
      }

      const scoreReq = buildScoreSubmissionRequest({ submissionId: SUBMISSION_ID, idempotencyKey: key })
      expect(scoreReq.ok).toBe(true)
      if (scoreReq.ok) expect(scoreMasterySubmissionSchema.safeParse(scoreReq.request).success).toBe(true)

      const teachingReq = buildPostSealTeachingRequest(OPP_ID)
      expect(teachingReq.ok).toBe(true)
      if (teachingReq.ok) expect(learnPostSealTeachingReferenceSchema.safeParse(teachingReq.request).success).toBe(true)

      const citeReq = buildPostSealCitationRequest({ assessmentOpportunityId: OPP_ID, sourceRef: 'src_1' })
      expect(citeReq.ok).toBe(true)

      // Pre-DB short-circuit rejects malformed IDs, revisions, keys
      expect(buildAssessmentReferenceRequest('bad id with spaces!').ok).toBe(false)
      expect(buildGrantAssessmentDeliveryRequest({ assessmentOpportunityId: OPP_ID, expectedRevision: 0, idempotencyKey: key }).ok).toBe(false)
      expect(buildGrantAssessmentDeliveryRequest({ assessmentOpportunityId: OPP_ID, expectedRevision: 1, idempotencyKey: 'short' }).ok).toBe(false)
      expect(buildPostSealCitationRequest({ assessmentOpportunityId: OPP_ID, sourceRef: '   ' }).ok).toBe(false)
    })

    it('rejects non-finite, blank, unit-suffixed, and malformed numeric inputs pre-network and rejects unknown/synthesized choice keys', () => {
      for (const bad of ['', '   ', 'NaN', '-NaN', 'Infinity', '-Infinity', 'inf', '4.0 mmol/L', '40 °C', '80%', '4/2', '4.2.1', 'abc', '9'.repeat(400)]) {
        const res = validatePhaseFNumericInput(bad, 'mmol/L per min')
        expect(res.valid, `expected "${bad}" to be rejected`).toBe(false)
      }

      const valid = validatePhaseFNumericInput(' 4.0 ', 'mmol/L per min')
      expect(valid.valid).toBe(true)
      if (valid.valid) {
        expect(valid.normalized).toBe('4.0')
        expect(valid.numericValue).toBe(4)
        expect(valid.payload).toEqual({ kind: 'numeric', value: 4, unit: 'mmol/L per min' })
      }

      const negZero = validatePhaseFNumericInput('-0', 'mmol/L')
      expect(negZero.valid).toBe(true)
      if (negZero.valid) {
        expect(Object.is(negZero.numericValue, 0)).toBe(true)
        expect(negZero.normalized).toBe('0')
      }

      const delivered = projectDeliveredAssessmentDto(makeDeliveredKeyed(), SERVER_KEYED_OPTIONS)
      expect(delivered.status).toBe('delivered')
      if (delivered.status === 'delivered' && delivered.activity.format === 'keyed') {
        expect(validatePhaseFKeyedSelection(null, delivered.activity.options).valid).toBe(false)
        expect(validatePhaseFKeyedSelection('synthesized_correct_key', delivered.activity.options).valid).toBe(false)
        const ok = validatePhaseFKeyedSelection('opt_srv_alpha_01', delivered.activity.options)
        expect(ok.valid).toBe(true)
      }
    })

    it('fails closed when keyed delivery omits server options, duplicates option IDs, or has maxSelections !== 1', () => {
      expect(projectDeliveredAssessmentDto(makeDeliveredKeyed(), null).status).toBe('unavailable')
      expect(projectDeliveredAssessmentDto(makeDeliveredKeyed(), [{ optionId: 'only_one', text: 'One' }]).status).toBe('unavailable')
      expect(projectDeliveredAssessmentDto(makeDeliveredKeyed(), [
        { optionId: 'dup_id', text: 'First' },
        { optionId: 'dup_id', text: 'Second' },
      ]).status).toBe('unavailable')
      expect(projectDeliveredAssessmentDto(makeDeliveredKeyed({
        responseSpec: { kind: 'keyed', version: 'response.v1', maxSelections: 2 },
      }), SERVER_KEYED_OPTIONS).status).toBe('unavailable')
      expect(projectDeliveredAssessmentDto(makeDeliveredKeyed({
        responseSpec: { kind: 'bounded_rubric', version: 'response.v1', maxCodeUnits: 12000 },
      })).status).toBe('unavailable')
    })

    it('strips ALL Learn Standard #20 private fields and blocks primary/secondary text leaks (G-03)', () => {
      const adversarialDelivery = makeDeliveredKeyed({
        answerKey: 'opt_srv_alpha_01',
        privateScoring: { kind: 'keyed', acceptedSets: [['opt_srv_alpha_01']] },
        rubric: 'SECRET_RUBRIC',
        generatorVersion: 'internal-gen-v9',
        providerModel: 'hidden-model',
        options: SERVER_KEYED_OPTIONS.map((opt, idx) => ({
          ...opt,
          isCorrect: idx === 0,
          weightPercent: idx === 0 ? 100 : 0,
          rubric: 'HIDDEN_OPTION_RUBRIC',
        })),
      })

      const deliveryProj = projectDeliveredAssessmentDto(adversarialDelivery)
      expect(deliveryProj.status).toBe('delivered')
      expect(scanClientStateForStandard20Leaks(deliveryProj, { allowPercentagesInContent: true })).toEqual([])
      const deliveryJson = JSON.stringify(deliveryProj)
      expect(deliveryJson).not.toContain('answerKey')
      expect(deliveryJson).not.toContain('privateScoring')
      expect(deliveryJson).not.toContain('SECRET_RUBRIC')
      expect(deliveryJson).not.toContain('isCorrect')
      expect(deliveryJson).not.toContain('weightPercent')
      expect(deliveryJson).not.toContain('generatorVersion')
      expect(deliveryJson).not.toContain('providerModel')

      // Response state strips scorePercent, thresholdPercent, criterionResults, attemptId, tolerances
      const adversarialResponse = makeResponseState({
        work: {
          ...makeResponseState().work,
          result: {
            attemptId: 'attempt_secret',
            scorePercent: 92,
            thresholdPercent: 80,
            scoreCommittedAt: COMMITTED_AT,
            feedbackCodes: ['pass'],
            criterionResults: [{ key: 'c1', awarded: true }],
            absoluteTolerance: 0.05,
            masteryCalculation: 'ema_0.85',
          },
        },
      })
      const respProj = projectResponseStateDto(adversarialResponse)
      expect(respProj.status).toBe('available')
      expect(scanClientStateForStandard20Leaks(respProj)).toEqual([])
      expect(JSON.stringify(respProj)).not.toContain('scorePercent')
      expect(JSON.stringify(respProj)).not.toContain('thresholdPercent')
      expect(JSON.stringify(respProj)).not.toContain('criterionResults')
      expect(JSON.stringify(respProj)).not.toContain('absoluteTolerance')
      expect(JSON.stringify(respProj)).not.toContain('masteryCalculation')

      // Post-seal teaching converts tier -> boolean (no T0/T1 stored) and rejects feedback with percentages/rubrics
      const cleanTeaching = projectPostSealTeachingDto(makePostSealTeaching())
      expect(cleanTeaching.status).toBe('available')
      expect(scanClientStateForStandard20Leaks(cleanTeaching)).toEqual([])
      expect(JSON.stringify(cleanTeaching)).not.toMatch(/\bT[0-2]\b/)

      const leakyFeedback = projectPostSealTeachingDto(makePostSealTeaching({
        feedback: {
          tier: 'T0',
          text: 'You scored 80% based on the scoring rubric.',
          citations: [{ sourceRef: 'src_1', label: 'Notes' }],
        },
      }))
      expect(leakyFeedback.status).toBe('unavailable')

      // Secondary text field check (instructions and citation label)
      const leakyInstructions = projectDeliveredAssessmentDto(makeDeliveredKeyed({
        instructions: 'Pass requires 80% on the grading criteria.',
      }), SERVER_KEYED_OPTIONS)
      expect(leakyInstructions.status).toBe('unavailable')

      const leakyCiteLabel = projectPostSealTeachingDto(makePostSealTeaching({
        feedback: {
          tier: 'T0',
          text: 'Revisit active-site bonding.',
          citations: [{ sourceRef: 'src_1', label: 'T0 Answer key reference' }],
        },
      }))
      expect(leakyCiteLabel.status).toBe('unavailable')

      const leakyCitationClaim = projectPostSealCitationSourceDto(makeCitationSource({
        evidence: {
          ...makeCitationSource().evidence,
          claims: [
            {
              ...makeCitationSource().evidence.claims[0],
              claimText: 'Hidden rubric criterion with numeric tolerance 0.1',
            },
          ],
        },
      }))
      expect(leakyCitationClaim.status).toBe('unavailable')
      expect(containsLearnStandard20Leak('酵素反応速度 Δ[P]/Δt', { allowPercentages: true })).toBe(false)
    })

    it('parses structured key-value observations and markdown tables safely from declaredStimulus', () => {
      const kv = parseDeclaredStimulus(KEYED_STIMULUS, 'Assay observation')
      expect(kv?.prose).toEqual(['Two enzymes are tested in parallel at 40 °C and 80 °C with excess substrate.'])
      expect(kv?.observations).toHaveLength(3)
      expect(kv?.table).toBeNull()

      const tbl = parseDeclaredStimulus(NUMERIC_TABLE_STIMULUS, 'Steady-state assay log')
      expect(tbl?.prose).toEqual(['During a steady-state enzyme assay with saturating substrate, product concentration rises linearly.'])
      expect(tbl?.table?.headers).toEqual(['Timepoint', 'Concentration', 'Condition'])
      expect(tbl?.table?.rows).toHaveLength(2)
    })
  })

  describe('end-to-end single-choice, numeric, mode, and 9 lifecycle/recovery states', () => {
    it('completes single-choice standard flow: ready -> grant -> deliver -> select -> seal -> score pass -> post-seal citation expansion', async () => {
      let stateCalls = 0
      const client = createMockClient({
        getAssessmentState: vi.fn(async () => {
          stateCalls += 1
          if (stateCalls === 1) {
            return makeAvailableState({
              revision: 1,
              phase: 'ready',
              capabilities: {
                version: LEARN_V2_ASSESSMENT_CAPABILITIES_VERSION,
                status: 'available',
                canDeliver: true,
                canSubmit: false,
                canRequestAssistance: false,
                canTeachSeparateCase: false,
                canReadFeedback: false,
                reasonCodes: [],
              },
            })
          }
          if (stateCalls === 2) return makeAvailableState({ revision: 2, phase: 'test_open' })
          return makeAvailableState({
            revision: 3,
            phase: 'scored_pass',
            submissionId: SUBMISSION_ID,
            capabilities: {
              version: LEARN_V2_ASSESSMENT_CAPABILITIES_VERSION,
              status: 'available',
              canDeliver: false,
              canSubmit: false,
              canRequestAssistance: true,
              canTeachSeparateCase: true,
              canReadFeedback: true,
              reasonCodes: [],
            },
          })
        }),
      })

      const wrapper = mount(PhaseFGradedActivityEntry, {
        props: {
          assessmentOpportunityId: OPP_ID,
          opportunityMode: 'standard',
          enabled: true,
          checkingAccess: false,
          subjectTitle: 'Biology 201',
          sessionTitle: 'Explain how temperature changes enzyme reaction rates',
          activityTitle: 'Enzyme activity across temperatures',
          deliveredOptions: SERVER_KEYED_OPTIONS,
          client,
        },
      })
      await flushAsync()

      expect(client.grantAssessmentDelivery).toHaveBeenCalledTimes(1)
      expect(client.getPostSealCitationSource).not.toHaveBeenCalled()
      expect(wrapper.get('[data-testid="phase-f-study-bench"]').attributes('data-state')).toBe('entry_fresh')
      expect(wrapper.find('[data-testid="phase-f-step-strip"]').exists()).toBe(true)
      expect(wrapper.find('[data-testid="phase-f-test-only-pill"]').exists()).toBe(false)
      expect(wrapper.find('[data-testid="phase-f-stimulus-observations"]').exists()).toBe(true)

      // Blank submit triggers inline validation with ZERO network calls
      await wrapper.get('[data-testid="phase-f-submit-button"]').trigger('click')
      await flushAsync(2)
      expect(client.acceptResponse).not.toHaveBeenCalled()
      expect(wrapper.get('[data-testid="phase-f-validation-error"]').text()).toContain('Choose an option before you submit.')

      // Select option A -> echo updates -> Clear -> reselect A
      await wrapper.get('[data-testid="phase-f-choice-option-A"] input').trigger('change')
      await flushAsync(2)
      expect(wrapper.get('[data-testid="phase-f-commitment-echo"]').text()).toContain('Option A')

      await wrapper.get('[data-testid="phase-f-clear-choice"]').trigger('click')
      await flushAsync(2)
      expect(wrapper.get('[data-testid="phase-f-commitment-echo"]').text()).toContain('No option selected yet')

      await wrapper.get('[data-testid="phase-f-choice-option-A"] input').trigger('change')
      await flushAsync(2)
      await wrapper.get('[data-testid="phase-f-submit-button"]').trigger('click')
      await flushAsync()

      expect(client.acceptResponse).toHaveBeenCalledWith(expect.objectContaining({
        version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
        response: expect.objectContaining({
          target: { assessmentOpportunityId: OPP_ID },
          expectedRevision: 2,
          payload: { kind: 'keyed', keys: ['opt_srv_alpha_01'] },
        }),
      }))
      expect(wrapper.get('[data-testid="phase-f-study-bench"]').attributes('data-state')).toBe('scored_result')
      expect(wrapper.get('[data-testid="phase-f-verdict-heading"]').text()).toBe('Passed')
      expect(wrapper.get('[data-testid="phase-f-sealed-answer-primary"]').text()).toBe('Option A')
      // Delivered question stays persistently visible alongside verdict
      expect(wrapper.get('[data-testid="phase-f-delivered-prompt"]').text()).toContain('Enzyme A speeding up')
      expect(wrapper.get('[data-testid="phase-f-feedback-prose"]').text()).toContain('active-site unfolding')
      expect(wrapper.text()).not.toContain('100%')
      expect(wrapper.text()).not.toContain('80%')
      expect(wrapper.text()).not.toMatch(/\bT[0-2]\b/)

      // Expand inline citation [1] strictly post-seal
      expect(client.getPostSealCitationSource).not.toHaveBeenCalled()
      await wrapper.get('[data-testid="phase-f-cite-inline-1"]').trigger('click')
      await flushAsync()
      expect(client.getPostSealCitationSource).toHaveBeenCalledTimes(1)
      expect(wrapper.get('[data-testid="phase-f-citation-passage"]').text()).toContain('collision frequency')

      // Continue to next part emits continue-teaching
      await wrapper.get('[data-testid="phase-f-next-step-cta"]').trigger('click')
      expect(wrapper.emitted('continue-teaching')).toHaveLength(1)
      wrapper.unmount()
    })

    it('consumes server-delivered deliveredOptions directly from getAssessment and getAssessmentDelivery without static prop override, and fails closed when absent or malformed (M4-06B)', async () => {
      // 1. Direct projection tests for server-projected deliveredOptions & getAssessmentDelivery envelope
      const directServerProj = projectDeliveredAssessmentDto(makeDeliveredKeyed({
        deliveredOptions: SERVER_KEYED_OPTIONS,
      }))
      expect(directServerProj.status).toBe('delivered')
      if (directServerProj.status === 'delivered' && directServerProj.activity.format === 'keyed') {
        expect(directServerProj.activity.options.map(o => o.optionId)).toEqual(SERVER_KEYED_OPTIONS.map(o => o.optionId))
      }

      // Server deliveredOptions takes precedence over stale explicit prop; malformed server deliveredOptions MUST fail closed even if a valid prop is passed
      const malformedServerOverProp = projectDeliveredAssessmentDto(
        makeDeliveredKeyed({ deliveredOptions: [{ optionId: 'only_one', text: 'Too few' }] }),
        SERVER_KEYED_OPTIONS,
      )
      expect(malformedServerOverProp.status).toBe('unavailable')

      // Rejects > 12 options, untrimmed optionId, and getAssessmentDelivery denied envelope
      expect(projectDeliveredAssessmentDto(makeDeliveredKeyed({
        deliveredOptions: Array.from({ length: 13 }, (_, i) => ({ optionId: `opt_${i}`, text: `Choice ${i}` })),
      })).status).toBe('unavailable')
      expect(projectDeliveredAssessmentDto(makeDeliveredKeyed({
        deliveredOptions: [
          { optionId: ' opt_untrimmed ', text: 'Choice A' },
          { optionId: 'opt_b', text: 'Choice B' },
        ],
      })).status).toBe('unavailable')
      expect(projectDeliveredAssessmentDto({
        admission: { version: 'learn-v2.help-admission.v1', status: 'denied', reasonCode: 'unavailable' },
        value: null,
      }).status).toBe('unavailable')

      const envelopeProj = projectDeliveredAssessmentDto({
        admission: { version: 'learn-v2.help-admission.v1', status: 'ordinary' },
        value: makeDeliveredKeyed({ deliveredOptions: SERVER_KEYED_OPTIONS }),
      })
      expect(envelopeProj.status).toBe('delivered')

      // 2. Composable + Entry mount with ZERO static deliveredOptions prop: consumes getAssessment().deliveredOptions directly
      const serverDeliveredClient = createMockClient({
        getAssessment: vi.fn(async () => makeDeliveredKeyed({ deliveredOptions: SERVER_KEYED_OPTIONS })),
      })
      const wrapper = mount(PhaseFGradedActivityEntry, {
        props: {
          assessmentOpportunityId: OPP_ID,
          opportunityMode: 'standard',
          enabled: true,
          checkingAccess: false,
          subjectTitle: 'Biology 201',
          sessionTitle: 'Explain enzyme kinetics',
          activityTitle: 'Server-delivered single-choice check',
          client: serverDeliveredClient,
        },
      })
      await flushAsync()

      expect(wrapper.get('[data-testid="phase-f-study-bench"]').attributes('data-state')).toBe('entry_fresh')
      expect(wrapper.get('[data-testid="phase-f-choice-option-A"]').text()).toContain('loses its folded active site')
      await wrapper.get('[data-testid="phase-f-choice-option-A"] input').trigger('change')
      await flushAsync(2)
      await wrapper.get('[data-testid="phase-f-submit-button"]').trigger('click')
      await flushAsync()
      expect(serverDeliveredClient.acceptResponse).toHaveBeenCalledWith(expect.objectContaining({
        response: expect.objectContaining({
          payload: { kind: 'keyed', keys: ['opt_srv_alpha_01'] },
        }),
      }))
      expect(wrapper.get('[data-testid="phase-f-study-bench"]').attributes('data-state')).toBe('scored_result')
      wrapper.unmount()

      // 3. Composable + Entry consumes getAssessmentDelivery envelope directly when provided
      const baseClient = createMockClient()
      const deliveryMutationClient: Partial<LearnPhaseFGradedActivityClient> = {
        grantAssessmentDelivery: baseClient.grantAssessmentDelivery,
        getAssessmentState: baseClient.getAssessmentState,
        getAssessmentDelivery: vi.fn(async () => ({
          admission: { version: 'learn-v2.help-admission.v1', status: 'ordinary' },
          value: makeDeliveredKeyed({ deliveredOptions: SERVER_KEYED_OPTIONS }),
        })),
        acceptResponse: baseClient.acceptResponse,
        scoreSubmission: baseClient.scoreSubmission,
        getResponseState: baseClient.getResponseState,
        getPostSealTeaching: baseClient.getPostSealTeaching,
        getPostSealCitationSource: baseClient.getPostSealCitationSource,
      }
      const deliveryWrapper = mount(PhaseFGradedActivityEntry, {
        props: {
          assessmentOpportunityId: OPP_ID,
          opportunityMode: 'standard',
          enabled: true,
          checkingAccess: false,
          client: deliveryMutationClient,
        },
      })
      await flushAsync()
      expect(deliveryMutationClient.getAssessmentDelivery).toHaveBeenCalledTimes(1)
      expect(deliveryWrapper.get('[data-testid="phase-f-study-bench"]').attributes('data-state')).toBe('entry_fresh')
      expect(deliveryWrapper.get('[data-testid="phase-f-choice-option-B"]').text()).toContain('consumes all available substrate')
      deliveryWrapper.unmount()

      // 4. Fails closed to unavailable when server getAssessment omits deliveredOptions and no static prop is provided
      const missingOptionsClient = createMockClient({
        getAssessment: vi.fn(async () => makeDeliveredKeyed()),
      })
      const missingWrapper = mount(PhaseFGradedActivityEntry, {
        props: {
          assessmentOpportunityId: OPP_ID,
          opportunityMode: 'standard',
          enabled: true,
          checkingAccess: false,
          client: missingOptionsClient,
        },
      })
      await flushAsync()
      expect(missingWrapper.get('[data-testid="phase-f-study-bench"]').attributes('data-state')).toBe('unavailable')
      missingWrapper.unmount()
    })

    it('handles numeric format with structured table, live commitment echo, inline validation, needs_review, and withdrawn citation (G-01)', async () => {
      let citeCalls = 0
      const client = createMockClient({
        getAssessment: vi.fn(async () => makeDeliveredNumeric()),
        scoreSubmission: vi.fn(async () => ({
          version: LEARN_PHASE_F_PUBLIC_API_VERSION,
          status: 'scored',
          submissionId: SUBMISSION_ID,
          result: {
            attemptId: 'attempt_num_1',
            scorePercent: 0,
            thresholdPercent: 80,
            scoreCommittedAt: COMMITTED_AT,
            feedbackCodes: ['needs_review'],
          },
        })),
        getResponseState: vi.fn(async () => makeResponseState({
          work: {
            ...makeResponseState().work,
            body: { bodyAvailability: 'available', payload: { kind: 'numeric', value: 4, unit: 'mmol/L per min' } },
            result: {
              attemptId: 'attempt_num_1',
              scorePercent: 0,
              thresholdPercent: 80,
              scoreCommittedAt: COMMITTED_AT,
              feedbackCodes: ['needs_review'],
            },
          },
        })),
        getPostSealCitationSource: vi.fn(async () => {
          citeCalls += 1
          if (citeCalls === 1) return makeCitationSource()
          return {
            version: LEARN_V2_POST_SEAL_TEACHING_VERSION,
            status: 'unavailable',
            reasonCode: 'unavailable',
          }
        }),
      })

      const wrapper = mount(PhaseFGradedActivityEntry, {
        props: {
          assessmentOpportunityId: OPP_ID,
          opportunityMode: 'standard',
          enabled: true,
          checkingAccess: false,
          subjectTitle: 'Biology 201',
          sessionTitle: 'Steady-state rate',
          activityTitle: 'Steady-state reaction rate',
          client,
        },
      })
      await flushAsync()

      expect(wrapper.find('[data-testid="phase-f-stimulus-table-wrap"] table').exists()).toBe(true)
      expect(wrapper.get('[data-testid="phase-f-declared-unit"]').text()).toContain('mmol/L per min')

      // Invalid numeric input with unit short-circuits pre-network
      await wrapper.get('[data-testid="phase-f-numeric-input"]').setValue('4.0 mmol/L')
      await flushAsync(2)
      expect(wrapper.get('[data-testid="phase-f-commitment-echo"]').text()).toContain('Fix number format to submit')
      await wrapper.get('[data-testid="phase-f-submit-button"]').trigger('click')
      await flushAsync(2)
      expect(client.acceptResponse).not.toHaveBeenCalled()
      expect(wrapper.get('[data-testid="phase-f-study-bench"]').attributes('data-state')).toBe('entry_invalid')
      expect(wrapper.get('[data-testid="phase-f-validation-error"]').text()).toContain('Enter only the number')

      // Fixing input clears error and updates live commitment echo
      await wrapper.get('[data-testid="phase-f-numeric-input"]').setValue('4.0')
      await flushAsync(2)
      expect(wrapper.find('[data-testid="phase-f-validation-error"]').exists()).toBe(false)
      expect(wrapper.get('[data-testid="phase-f-commitment-echo"]').text()).toContain('4.0 mmol/L per min')

      await wrapper.get('[data-testid="phase-f-submit-button"]').trigger('click')
      await flushAsync()

      expect(client.acceptResponse).toHaveBeenCalledWith(expect.objectContaining({
        response: expect.objectContaining({
          payload: { kind: 'numeric', value: 4, unit: 'mmol/L per min' },
        }),
      }))
      expect(wrapper.get('[data-testid="phase-f-verdict-heading"]').text()).toBe('Not yet')
      expect(wrapper.get('[data-testid="phase-f-sealed-answer-primary"]').text()).toBe('4 mmol/L per min')

      // Expand citation first time -> shows excerpt; collapse & re-expand after withdrawal -> wipes excerpt & dependent feedback fail-closed (G-01)
      await wrapper.get('[data-testid="phase-f-source-toggle-1"]').trigger('click')
      await flushAsync()
      expect(wrapper.get('[data-testid="phase-f-citation-passage"]').text()).toContain('collision frequency')

      await wrapper.get('[data-testid="phase-f-source-toggle-1"]').trigger('click')
      await flushAsync(2)
      await wrapper.get('[data-testid="phase-f-source-toggle-1"]').trigger('click')
      await flushAsync()
      expect(wrapper.get('[data-testid="phase-f-feedback-withdrawn"]').exists()).toBe(true)
      expect(wrapper.get('[data-testid="phase-f-citation-withdrawn"]').text()).toContain('withdrawn or changed')
      expect(wrapper.find('[data-testid="phase-f-feedback-prose"]').exists()).toBe(false)
      expect(wrapper.text()).not.toContain('collision frequency')
      expect(wrapper.text()).not.toContain('active-site unfolding')

      await wrapper.get('[data-testid="phase-f-next-step-cta"]').trigger('click')
      expect(wrapper.emitted('open-review')).toHaveLength(1)
      wrapper.unmount()
    })

    it('invalidates in-flight citation reads on collapse so reopening after withdrawal fires a fresh live read and never renders stale passages (G-01, G-08)', async () => {
      let resolveFirstCite!: (value: unknown) => void
      let resolveSecondCite!: (value: unknown) => void
      let citeCalls = 0

      const client = createMockClient({
        getPostSealCitationSource: vi.fn(async () => {
          citeCalls += 1
          if (citeCalls === 1) {
            return await new Promise((resolveFn) => {
              resolveFirstCite = resolveFn
            })
          }
          return await new Promise((resolveFn) => {
            resolveSecondCite = resolveFn
          })
        }),
      })

      const wrapper = mount(PhaseFGradedActivityEntry, {
        props: {
          assessmentOpportunityId: OPP_ID,
          opportunityMode: 'standard',
          enabled: true,
          checkingAccess: false,
          deliveredOptions: SERVER_KEYED_OPTIONS,
          client,
        },
      })
      await flushAsync()

      await wrapper.get('[data-testid="phase-f-choice-option-A"] input').trigger('change')
      await wrapper.get('[data-testid="phase-f-submit-button"]').trigger('click')
      await flushAsync()

      expect(wrapper.get('[data-testid="phase-f-feedback-prose"]').text()).toContain('active-site unfolding')

      // Expand #1 while read stays pending
      await wrapper.get('[data-testid="phase-f-cite-inline-1"]').trigger('click')
      await flushAsync(2)
      expect(client.getPostSealCitationSource).toHaveBeenCalledTimes(1)
      expect(wrapper.get('[data-testid="phase-f-citation-passage"]').text()).toContain('Loading cited source')

      // Collapse while first read is still pending
      await wrapper.get('[data-testid="phase-f-cite-inline-1"]').trigger('click')
      await flushAsync(2)
      expect(wrapper.find('[data-testid="phase-f-citation-passage"]').exists()).toBe(false)

      // Source is withdrawn on server; learner reopens -> MUST fire a 2nd live read (never short-circuiting on stale loading)
      await wrapper.get('[data-testid="phase-f-cite-inline-1"]').trigger('click')
      await flushAsync(2)
      expect(client.getPostSealCitationSource).toHaveBeenCalledTimes(2)
      expect(wrapper.get('[data-testid="phase-f-citation-passage"]').text()).toContain('Loading cited source')

      // First delayed read resolves with the OLD passage -> MUST be discarded by per-citation expandGeneration!
      resolveFirstCite(makeCitationSource())
      await flushAsync()
      expect(wrapper.text()).not.toContain('non-covalent active-site bonds break')
      expect(wrapper.get('[data-testid="phase-f-citation-passage"]').text()).not.toContain('collision frequency')
      expect(wrapper.get('[data-testid="phase-f-citation-passage"]').text()).toContain('Loading cited source')

      // Second read resolves withdrawn -> withdrawal notice renders, old passage never renders, dependent feedback is suppressed!
      resolveSecondCite({
        version: LEARN_V2_POST_SEAL_TEACHING_VERSION,
        status: 'unavailable',
        reasonCode: 'evidence_unavailable',
      })
      await flushAsync()
      expect(wrapper.text()).not.toContain('non-covalent active-site bonds break')
      expect(wrapper.text()).not.toContain('active-site unfolding')
      expect(wrapper.find('[data-testid="phase-f-feedback-prose"]').exists()).toBe(false)
      expect(wrapper.get('[data-testid="phase-f-feedback-withdrawn"]').exists()).toBe(true)
      expect(wrapper.get('[data-testid="phase-f-citation-withdrawn"]').text()).toContain('withdrawn or changed')
      expect(wrapper.vm.controller.postSealFeedback.value).toBeNull()
      wrapper.unmount()
    })

    it('immediately suppresses dependent feedback text in PhaseFVerdictBench on confirmed citation withdrawal (unavailable / evidence_unavailable / null)', async () => {
      for (const withdrawnPayload of [
        { version: LEARN_V2_POST_SEAL_TEACHING_VERSION, status: 'unavailable', reasonCode: 'unavailable' },
        { version: LEARN_V2_POST_SEAL_TEACHING_VERSION, status: 'unavailable', reasonCode: 'evidence_unavailable' },
        null,
      ]) {
        const client = createMockClient({
          getPostSealCitationSource: vi.fn(async () => withdrawnPayload),
        })
        const wrapper = mount(PhaseFGradedActivityEntry, {
          props: {
            assessmentOpportunityId: OPP_ID,
            opportunityMode: 'standard',
            enabled: true,
            checkingAccess: false,
            deliveredOptions: SERVER_KEYED_OPTIONS,
            client,
          },
        })
        await flushAsync()

        await wrapper.get('[data-testid="phase-f-choice-option-A"] input').trigger('change')
        await wrapper.get('[data-testid="phase-f-submit-button"]').trigger('click')
        await flushAsync()

        expect(wrapper.get('[data-testid="phase-f-feedback-prose"]').text()).toContain('active-site unfolding')

        await wrapper.get('[data-testid="phase-f-cite-inline-1"]').trigger('click')
        await flushAsync()

        expect(wrapper.find('[data-testid="phase-f-feedback-prose"]').exists()).toBe(false)
        expect(wrapper.get('[data-testid="phase-f-feedback-withdrawn"]').exists()).toBe(true)
        expect(wrapper.get('[data-testid="phase-f-citation-withdrawn"]').text()).toContain('withdrawn or changed')
        expect(wrapper.text()).not.toContain('active-site unfolding')
        expect(wrapper.text()).not.toContain('rising thermal energy')
        expect(wrapper.vm.controller.postSealFeedback.value).toBeNull()
        wrapper.unmount()
      }
    })

    it('retains keyboard focus on the feedback withdrawal notice when feedback and lesson share a sourceRef while Guided Review is closed', async () => {
      const client = createMockClient({
        getPostSealTeaching: vi.fn(async () => makePostSealTeaching({
          lesson: {
            tier: 'T0',
            paragraphs: ['Higher heat first increases collision frequency before unfolding the enzyme active site.'],
            citations: [{ sourceRef: 'src_bio_notes_1', label: 'Biology notes: Enzymes and temperature' }],
          },
        })),
        getPostSealCitationSource: vi.fn(async () => ({
          version: LEARN_V2_POST_SEAL_TEACHING_VERSION,
          status: 'unavailable',
          reasonCode: 'evidence_unavailable',
        })),
      })
      const wrapper = mount(PhaseFGradedActivityEntry, {
        attachTo: document.body,
        props: {
          assessmentOpportunityId: OPP_ID,
          opportunityMode: 'standard',
          enabled: true,
          checkingAccess: false,
          deliveredOptions: SERVER_KEYED_OPTIONS,
          client,
        },
      })
      await flushAsync()

      await wrapper.get('[data-testid="phase-f-choice-option-A"] input').trigger('change')
      await wrapper.get('[data-testid="phase-f-submit-button"]').trigger('click')
      await flushAsync()

      const citeBtn = wrapper.get('[data-testid="phase-f-cite-inline-1"]')
      ;(citeBtn.element as HTMLElement).focus()
      expect(document.activeElement).toBe(citeBtn.element)

      await citeBtn.trigger('click')
      await flushAsync(4)

      const withdrawnNotice = wrapper.get('[data-testid="phase-f-citation-withdrawn"]').element
      expect(wrapper.vm.controller.guidedReviewOpen.value).toBe(false)
      expect(wrapper.vm.controller.lessonSuppressedNotice.value).toBeTruthy()
      expect(document.activeElement).toBe(withdrawnNotice)
      wrapper.unmount()
    })

    it('enforces test_only border-input visual treatment and strips teaching hints, step strip, and later-teaching transitions', async () => {
      const client = createMockClient()
      const wrapper = mount(PhaseFGradedActivityEntry, {
        props: {
          assessmentOpportunityId: OPP_ID,
          opportunityMode: 'test_only',
          enabled: true,
          checkingAccess: false,
          subjectTitle: 'Biology 201',
          sessionTitle: 'Delayed transfer check',
          activityTitle: 'Enzyme activity across temperatures',
          deliveredOptions: SERVER_KEYED_OPTIONS,
          client,
        },
      })
      await flushAsync()

      expect(wrapper.find('[data-testid="phase-f-step-strip"]').exists()).toBe(false)
      expect(wrapper.find('[data-testid="phase-f-test-only-pill"]').exists()).toBe(true)
      expect(wrapper.find('[data-testid="phase-f-test-lock-band"]').exists()).toBe(true)
      expect(wrapper.get('[data-testid="phase-f-entry-bench"]').classes()).toContain('border-input')

      await wrapper.get('[data-testid="phase-f-choice-option-A"] input').trigger('change')
      await wrapper.get('[data-testid="phase-f-submit-button"]').trigger('click')
      await flushAsync()

      expect(wrapper.get('[data-testid="phase-f-verdict-bench"]').classes()).toContain('border-input')
      expect(wrapper.get('[data-testid="phase-f-next-step-cta"]').text()).toBe('Return to Today')
      await wrapper.get('[data-testid="phase-f-next-step-cta"]').trigger('click')
      expect(wrapper.emitted('leave')).toHaveLength(1)
      expect(wrapper.emitted('continue-teaching')).toBeUndefined()
      wrapper.unmount()
    })

    it('restores a mid-entry draft from device storage and wipes it once sealed (entry_resumed)', async () => {
      const storageKey = buildLocalDraftStorageKey(OPP_ID, GRANT_ID, PROMPT_DIGEST)
      writePhaseFLocalDraft(storageKey, {
        format: 'keyed',
        selectedOptionId: 'opt_srv_gamma_03',
        numericText: '',
        savedAt: Date.now(),
      })

      const client = createMockClient()
      const wrapper = mount(PhaseFGradedActivityEntry, {
        props: {
          assessmentOpportunityId: OPP_ID,
          opportunityMode: 'standard',
          enabled: true,
          checkingAccess: false,
          deliveredOptions: SERVER_KEYED_OPTIONS,
          client,
        },
      })
      await flushAsync()

      expect(wrapper.get('[data-testid="phase-f-study-bench"]').attributes('data-state')).toBe('entry_resumed')
      expect(wrapper.find('[data-testid="phase-f-draft-restored-band"]').exists()).toBe(true)
      expect(wrapper.get('[data-testid="phase-f-commitment-echo"]').text()).toContain('Option C')

      await wrapper.get('[data-testid="phase-f-submit-button"]').trigger('click')
      await flushAsync()
      expect(window.sessionStorage.getItem(storageKey)).toBeNull()
      wrapper.unmount()
    })

    it('polls scoring_pending on an epoch-scoped timer and settles cleanly via scoreMasterySubmission when getResponseState returns work.result: null (Learn Standards #14 & #15)', async () => {
      vi.useFakeTimers()
      let scoreCalls = 0
      const client = createMockClient({
        scoreSubmission: vi.fn(async () => {
          scoreCalls += 1
          if (scoreCalls === 1) {
            return {
              version: LEARN_PHASE_F_PUBLIC_API_VERSION,
              status: 'scoring_pending',
              submissionId: SUBMISSION_ID,
              reasonCodes: [],
            }
          }
          return {
            version: LEARN_PHASE_F_PUBLIC_API_VERSION,
            status: 'scored',
            submissionId: SUBMISSION_ID,
            result: {
              attemptId: 'attempt_polled_001',
              scorePercent: 100,
              thresholdPercent: 80,
              scoreCommittedAt: COMMITTED_AT,
              feedbackCodes: ['pass'],
            },
          }
        }),
        getAssessmentState: vi.fn(async () => {
          if (scoreCalls >= 2) {
            return makeAvailableState({ revision: 3, phase: 'scored_pass', submissionId: SUBMISSION_ID })
          }
          return makeAvailableState({ revision: 2, phase: 'test_open' })
        }),
        getResponseState: vi.fn(async () => makeResponseState({
          work: { ...makeResponseState().work, result: null },
        })),
      })

      const wrapper = mount(PhaseFGradedActivityEntry, {
        props: {
          assessmentOpportunityId: OPP_ID,
          opportunityMode: 'standard',
          enabled: true,
          checkingAccess: false,
          deliveredOptions: SERVER_KEYED_OPTIONS,
          pollIntervalMs: 100,
          client,
        },
      })
      await flushAsync()

      await wrapper.get('[data-testid="phase-f-choice-option-A"] input').trigger('change')
      await wrapper.get('[data-testid="phase-f-submit-button"]').trigger('click')
      await flushAsync()

      expect(wrapper.get('[data-testid="phase-f-study-bench"]').attributes('data-state')).toBe('sealed_pending')
      expect(wrapper.get('[data-testid="phase-f-verdict-heading"]').text()).toBe('Answer saved')

      await vi.advanceTimersByTimeAsync(120)
      await flushAsync()

      expect(client.scoreSubmission).toHaveBeenCalledTimes(2)
      expect(wrapper.get('[data-testid="phase-f-study-bench"]').attributes('data-state')).toBe('scored_result')
      expect(wrapper.get('[data-testid="phase-f-verdict-heading"]').text()).toBe('Passed')
      expect(wrapper.get('[data-testid="phase-f-feedback-prose"]').text()).toContain('active-site unfolding')
      wrapper.unmount()
    })

    it('reconciles a reloaded already-scored numeric submission via deterministic scoreMasterySubmission when real getResponseState returns work.result: null', async () => {
      vi.useFakeTimers()
      const expectedKey = createDeterministicPhaseFScoreKey(SUBMISSION_ID)
      expect(scoreMasterySubmissionSchema.safeParse({
        version: LEARN_PHASE_F_PUBLIC_API_VERSION,
        submissionId: SUBMISSION_ID,
        idempotencyKey: expectedKey,
      }).success).toBe(true)

      const scoreSubmission = vi.fn(async () => ({
        version: LEARN_PHASE_F_PUBLIC_API_VERSION,
        status: 'scored',
        submissionId: SUBMISSION_ID,
        result: {
          attemptId: 'attempt_reload_num_1',
          scorePercent: 100,
          thresholdPercent: 80,
          scoreCommittedAt: COMMITTED_AT,
          feedbackCodes: ['pass'],
        },
      }))
      const getResponseState = vi.fn(async () => makeResponseState({
        work: {
          ...makeResponseState().work,
          body: { bodyAvailability: 'available', payload: { kind: 'numeric', value: 4, unit: 'mmol/L per min' } },
          // Strictly matches real convex/lib/learnV2Responses.ts:1178-1184 which ALWAYS returns result: null
          result: null,
        },
      }))
      const getPostSealTeaching = vi.fn(async () => makePostSealTeaching())

      const client = createMockClient({
        getAssessmentState: vi.fn(async () => makeAvailableState({
          revision: 3,
          phase: 'scored_pass',
          submissionId: SUBMISSION_ID,
          capabilities: {
            version: LEARN_V2_ASSESSMENT_CAPABILITIES_VERSION,
            status: 'available',
            canDeliver: false,
            canSubmit: false,
            canRequestAssistance: true,
            canTeachSeparateCase: true,
            canReadFeedback: true,
            reasonCodes: [],
          },
        })),
        getAssessment: vi.fn(async () => makeDeliveredNumeric({ phase: 'scored_pass' })),
        getResponseState,
        scoreSubmission,
        getPostSealTeaching,
      })

      const wrapper = mount(PhaseFGradedActivityEntry, {
        props: {
          assessmentOpportunityId: OPP_ID,
          opportunityMode: 'standard',
          enabled: true,
          checkingAccess: false,
          pollIntervalMs: 100,
          client,
        },
      })
      await flushAsync()

      expect(scoreSubmission).toHaveBeenCalledTimes(1)
      expect(scoreSubmission).toHaveBeenCalledWith({
        version: LEARN_PHASE_F_PUBLIC_API_VERSION,
        submissionId: SUBMISSION_ID,
        idempotencyKey: expectedKey,
      })
      expect(getPostSealTeaching).toHaveBeenCalledTimes(1)
      expect(wrapper.get('[data-testid="phase-f-study-bench"]').attributes('data-state')).toBe('scored_result')
      expect(wrapper.get('[data-testid="phase-f-verdict-heading"]').text()).toBe('Passed')
      expect(wrapper.get('[data-testid="phase-f-sealed-answer-primary"]').text()).toBe('4 mmol/L per min')
      expect(wrapper.get('[data-testid="phase-f-feedback-prose"]').text()).toContain('active-site unfolding')
      expect(wrapper.text()).not.toContain('100%')
      expect(wrapper.text()).not.toContain('80%')

      // Verify zero stray polling timers remain after authoritative reload settlement
      const callsBefore = scoreSubmission.mock.calls.length
      await vi.advanceTimersByTimeAsync(1_000)
      await flushAsync()
      expect(scoreSubmission).toHaveBeenCalledTimes(callsBefore)
      wrapper.unmount()
    })

    it('surfaces an explicit Check result again recovery CTA when scoring_pending polling exhausts max attempts and recovers cleanly on click', async () => {
      vi.useFakeTimers()
      let scoreCalls = 0
      const scoreSubmission = vi.fn(async () => {
        scoreCalls += 1
        if (scoreCalls <= 3) {
          return {
            version: LEARN_PHASE_F_PUBLIC_API_VERSION,
            status: 'scoring_pending',
            submissionId: SUBMISSION_ID,
            reasonCodes: [],
          }
        }
        return {
          version: LEARN_PHASE_F_PUBLIC_API_VERSION,
          status: 'scored',
          submissionId: SUBMISSION_ID,
          result: {
            attemptId: 'attempt_after_exhaust',
            scorePercent: 100,
            thresholdPercent: 80,
            scoreCommittedAt: COMMITTED_AT,
            feedbackCodes: ['pass'],
          },
        }
      })

      const client = createMockClient({
        getAssessmentState: vi.fn(async () => makeAvailableState({
          revision: 3,
          phase: scoreCalls >= 4 ? 'scored_pass' : 'scoring_pending',
          submissionId: SUBMISSION_ID,
        })),
        getAssessment: vi.fn(async () => makeDeliveredNumeric({ phase: 'scoring_pending' })),
        // Real backend always returns work.result: null
        getResponseState: vi.fn(async () => makeResponseState({
          work: {
            ...makeResponseState().work,
            body: { bodyAvailability: 'available', payload: { kind: 'numeric', value: 4, unit: 'mmol/L per min' } },
            result: null,
          },
        })),
        scoreSubmission,
      })

      const wrapper = mount(PhaseFGradedActivityEntry, {
        props: {
          assessmentOpportunityId: OPP_ID,
          opportunityMode: 'standard',
          enabled: true,
          checkingAccess: false,
          pollIntervalMs: 50,
          maxScoringPolls: 2,
          client,
        },
      })
      await flushAsync()

      // Initial hydrate reconciled once (scoring_pending) -> sealed_pending
      expect(scoreCalls).toBe(1)
      expect(wrapper.get('[data-testid="phase-f-study-bench"]').attributes('data-state')).toBe('sealed_pending')

      // Poll #1
      await vi.advanceTimersByTimeAsync(60)
      await flushAsync()
      expect(scoreCalls).toBe(2)
      expect(wrapper.get('[data-testid="phase-f-study-bench"]').attributes('data-state')).toBe('sealed_pending')

      // Poll #2 hits maxScoringPolls -> transitions cleanly to explicit user-actionable recovery banner!
      await vi.advanceTimersByTimeAsync(60)
      await flushAsync()
      expect(scoreCalls).toBe(3)
      expect(wrapper.get('[data-testid="phase-f-study-bench"]').attributes('data-state')).toBe('retryable_error')
      expect(wrapper.get('[data-testid="phase-f-verdict-heading"]').text()).toBe('Still waiting on your result')
      expect(wrapper.get('[data-testid="phase-f-retry-scoring"]').text()).toContain('Check result again')

      // Clicking Check result again preserves submissionId and settles cleanly to Passed
      await wrapper.get('[data-testid="phase-f-retry-scoring"]').trigger('click')
      await flushAsync()
      expect(scoreCalls).toBe(4)
      expect(scoreSubmission).toHaveBeenLastCalledWith({
        version: LEARN_PHASE_F_PUBLIC_API_VERSION,
        submissionId: SUBMISSION_ID,
        idempotencyKey: createDeterministicPhaseFScoreKey(SUBMISSION_ID),
      })
      expect(wrapper.get('[data-testid="phase-f-study-bench"]').attributes('data-state')).toBe('scored_result')
      expect(wrapper.get('[data-testid="phase-f-verdict-heading"]').text()).toBe('Passed')
      wrapper.unmount()
    })

    it('fetches getPostSealTeaching immediately and leaves zero stray poll timer when scoreSubmission returns scored while getResponseState still lags', async () => {
      vi.useFakeTimers()
      let getAssessmentStateCalls = 0
      const getResponseState = vi.fn(async () => makeResponseState({
        work: {
          ...makeResponseState().work,
          result: null,
        },
      }))
      const getPostSealTeaching = vi.fn(async () => makePostSealTeaching())
      const client = createMockClient({
        getAssessmentState: vi.fn(async () => {
          getAssessmentStateCalls += 1
          if (getAssessmentStateCalls === 1) {
            return makeAvailableState({ revision: 2, phase: 'test_open' })
          }
          return makeAvailableState({ revision: 3, phase: 'scoring_pending', submissionId: SUBMISSION_ID })
        }),
        getResponseState,
        getPostSealTeaching,
        scoreSubmission: vi.fn(async () => ({
          version: LEARN_PHASE_F_PUBLIC_API_VERSION,
          status: 'scored',
          submissionId: SUBMISSION_ID,
          result: {
            attemptId: 'attempt_001',
            scorePercent: 100,
            thresholdPercent: 80,
            scoreCommittedAt: COMMITTED_AT,
            feedbackCodes: ['pass'],
          },
        })),
      })

      const wrapper = mount(PhaseFGradedActivityEntry, {
        props: {
          assessmentOpportunityId: OPP_ID,
          opportunityMode: 'standard',
          enabled: true,
          checkingAccess: false,
          deliveredOptions: SERVER_KEYED_OPTIONS,
          pollIntervalMs: 100,
          client,
        },
      })
      await flushAsync()

      await wrapper.get('[data-testid="phase-f-choice-option-A"] input').trigger('change')
      await wrapper.get('[data-testid="phase-f-submit-button"]').trigger('click')
      await flushAsync()

      expect(wrapper.get('[data-testid="phase-f-study-bench"]').attributes('data-state')).toBe('scored_result')
      expect(wrapper.get('[data-testid="phase-f-verdict-heading"]').text()).toBe('Passed')
      expect(getPostSealTeaching).toHaveBeenCalledTimes(1)
      expect(wrapper.find('[data-testid="phase-f-feedback-pane"]').exists()).toBe(true)
      expect(wrapper.find('[data-testid="phase-f-feedback-prose"]').exists()).toBe(true)

      const responseCallsAfterSettle = getResponseState.mock.calls.length
      const stateCallsAfterSettle = getAssessmentStateCalls
      await vi.advanceTimersByTimeAsync(1_000)
      await flushAsync()

      expect(getResponseState).toHaveBeenCalledTimes(responseCallsAfterSettle)
      expect(getAssessmentStateCalls).toBe(stateCallsAfterSettle)
      wrapper.unmount()
    })

    it('clears pre-existing sessionStorage drafts on disabled/access-denied before delivery hydration and on opportunity reset (G-01)', async () => {
      const targetKey = buildLocalDraftStorageKey(OPP_ID, GRANT_ID, PROMPT_DIGEST)
      const siblingKey = buildLocalDraftStorageKey('opp_phase_f_other', 'exp_grant_other', PROMPT_DIGEST)
      const unrelatedKey = 'budds:unrelated-session-key'
      window.sessionStorage.setItem(unrelatedKey, 'keep')

      const seedDrafts = () => {
        writePhaseFLocalDraft(targetKey, {
          format: 'keyed',
          selectedOptionId: 'opt_srv_alpha_01',
          numericText: '',
          savedAt: Date.now(),
        })
        writePhaseFLocalDraft(siblingKey, {
          format: 'numeric',
          selectedOptionId: null,
          numericText: '4.0',
          savedAt: Date.now(),
        })
      }

      const listPhaseFDraftKeys = () => {
        const keys: string[] = []
        for (let i = 0; i < window.sessionStorage.length; i += 1) {
          const key = window.sessionStorage.key(i)
          if (key && key.startsWith(LEARN_PHASE_F_LOCAL_DRAFT_PREFIX)) keys.push(key)
        }
        return keys
      }

      // Case 1: getAssessmentState returns { status: 'disabled' } BEFORE delivery hydration (currentDraftStorageKey === null)
      seedDrafts()
      const disabledClient = createMockClient({
        getAssessmentState: vi.fn(async () => ({
          version: LEARN_PHASE_F_PUBLIC_API_VERSION,
          status: 'disabled',
          reasonCodes: ['disabled'],
        })),
      })
      const disabledWrapper = mount(PhaseFGradedActivityEntry, {
        props: {
          assessmentOpportunityId: OPP_ID,
          opportunityMode: 'standard',
          enabled: true,
          checkingAccess: false,
          deliveredOptions: SERVER_KEYED_OPTIONS,
          client: disabledClient,
        },
      })
      await flushAsync()

      expect(disabledWrapper.get('[data-testid="phase-f-study-bench"]').attributes('data-state')).toBe('access_denied')
      expect(listPhaseFDraftKeys()).toEqual([])
      expect(window.sessionStorage.getItem(unrelatedKey)).toBe('keep')
      disabledWrapper.unmount()

      // Case 2: getAssessmentState throws access-denied error BEFORE delivery hydration
      seedDrafts()
      const deniedClient = createMockClient({
        getAssessmentState: vi.fn(async () => {
          throw new Error('Unauthorized: learner access revoked')
        }),
      })
      const deniedWrapper = mount(PhaseFGradedActivityEntry, {
        props: {
          assessmentOpportunityId: OPP_ID,
          opportunityMode: 'standard',
          enabled: true,
          checkingAccess: false,
          deliveredOptions: SERVER_KEYED_OPTIONS,
          client: deniedClient,
        },
      })
      await flushAsync()

      expect(deniedWrapper.get('[data-testid="phase-f-study-bench"]').attributes('data-state')).toBe('access_denied')
      expect(listPhaseFDraftKeys()).toEqual([])
      expect(window.sessionStorage.getItem(unrelatedKey)).toBe('keep')
      deniedWrapper.unmount()

      // Case 3: Opportunity reset before delivery hydration sweeps only that opportunity's drafts
      seedDrafts()
      const pendingClient = createMockClient({
        getAssessmentState: vi.fn(() => new Promise(() => {})),
      })
      const resetWrapper = mount(PhaseFGradedActivityEntry, {
        props: {
          assessmentOpportunityId: OPP_ID,
          opportunityMode: 'standard',
          enabled: true,
          checkingAccess: false,
          deliveredOptions: SERVER_KEYED_OPTIONS,
          client: pendingClient,
        },
      })
      await flushAsync(2)
      resetWrapper.vm.controller.wipeHydratedState('reset')
      expect(window.sessionStorage.getItem(targetKey)).toBeNull()
      expect(window.sessionStorage.getItem(siblingKey)).not.toBeNull()
      expect(window.sessionStorage.getItem(unrelatedKey)).toBe('keep')
      resetWrapper.unmount()
    })

    it('invalidates controllerEpoch when checkingAccess flips false -> true mid-flight so stale reads and mutations are discarded (G-08)', async () => {
      let resolveInFlightState!: (value: unknown) => void
      let resolveInFlightSubmit!: (value: unknown) => void
      let stateCallCount = 0

      const client = createMockClient({
        getAssessmentState: vi.fn(async () => {
          stateCallCount += 1
          if (stateCallCount === 1) {
            return await new Promise((resolveFn) => {
              resolveInFlightState = resolveFn
            })
          }
          return makeAvailableState({ revision: 2, phase: 'test_open' })
        }),
        acceptResponse: vi.fn(async () => await new Promise((resolveFn) => {
          resolveInFlightSubmit = resolveFn
        })),
      })

      const wrapper = mount(PhaseFGradedActivityEntry, {
        props: {
          assessmentOpportunityId: OPP_ID,
          opportunityMode: 'standard',
          enabled: true,
          checkingAccess: false,
          deliveredOptions: SERVER_KEYED_OPTIONS,
          client,
        },
      })
      await flushAsync(2)
      expect(stateCallCount).toBe(1)

      // Flip checkingAccess false -> true while initial read is in-flight
      await wrapper.setProps({ checkingAccess: true })
      await flushAsync(2)
      expect(wrapper.get('[data-testid="phase-f-study-bench"]').attributes('data-state')).toBe('checking_access')

      // Stale read settles after checkingAccess flipped true -> MUST be discarded (no getAssessment call, no hydration)
      resolveInFlightState(makeAvailableState({ revision: 2, phase: 'test_open' }))
      await flushAsync()
      expect(client.getAssessment).not.toHaveBeenCalled()
      expect(wrapper.vm.controller.deliveredActivity.value).toBeNull()

      // Release checkingAccess -> hydrates cleanly
      await wrapper.setProps({ checkingAccess: false })
      await flushAsync()
      expect(wrapper.get('[data-testid="phase-f-study-bench"]').attributes('data-state')).toBe('entry_fresh')
      expect(wrapper.get('[data-testid="phase-f-keyed-fieldset"]').element.firstElementChild?.tagName).toBe('LEGEND')

      // Start an in-flight submit mutation, then flip checkingAccess false -> true mid-flight
      await wrapper.get('[data-testid="phase-f-choice-option-A"] input').trigger('change')
      const submitPromise = wrapper.vm.controller.submitAnswer()
      await flushAsync(2)
      expect(client.acceptResponse).toHaveBeenCalledTimes(1)

      await wrapper.setProps({ checkingAccess: true })
      await flushAsync(2)
      expect(wrapper.get('[data-testid="phase-f-study-bench"]').attributes('data-state')).toBe('checking_access')
      expect(wrapper.vm.controller.submitting.value).toBe(false)
      expect(wrapper.vm.controller.busy.value).toBe(false)

      // Stale mutation settles -> MUST be rejected as stale_epoch and NOT trigger scoreSubmission or seal state
      resolveInFlightSubmit({
        kind: 'accepted',
        version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
        target: { assessmentOpportunityId: OPP_ID },
        submissionId: SUBMISSION_ID,
        acceptedAt: ACCEPTED_AT,
        revision: 3,
        phase: 'submitted_sealed',
        bodyAvailability: 'available',
      })
      const submitResult = await submitPromise
      await flushAsync()

      expect(submitResult).toEqual({ ok: false, reason: 'stale_epoch' })
      expect(client.scoreSubmission).not.toHaveBeenCalled()
      expect(wrapper.vm.controller.isSealed.value).toBe(false)
      wrapper.unmount()
    })

    it('renders already_submitted receipt on already_accepted and opens scored result on user click', async () => {
      const client = createMockClient({
        acceptResponse: vi.fn(async () => ({
          kind: 'rejected',
          version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
          reasonCode: 'already_accepted',
        })),
      })

      const wrapper = mount(PhaseFGradedActivityEntry, {
        props: {
          assessmentOpportunityId: OPP_ID,
          opportunityMode: 'standard',
          enabled: true,
          checkingAccess: false,
          deliveredOptions: SERVER_KEYED_OPTIONS,
          client,
        },
      })
      await flushAsync()

      await wrapper.get('[data-testid="phase-f-choice-option-A"] input').trigger('change')
      await wrapper.get('[data-testid="phase-f-submit-button"]').trigger('click')
      await flushAsync()

      expect(wrapper.get('[data-testid="phase-f-study-bench"]').attributes('data-state')).toBe('already_submitted')
      expect(wrapper.get('[data-testid="phase-f-verdict-heading"]').text()).toBe('Already submitted')

      await wrapper.get('[data-testid="phase-f-open-scored-result"]').trigger('click')
      await flushAsync()
      expect(wrapper.get('[data-testid="phase-f-study-bench"]').attributes('data-state')).toBe('scored_result')
      expect(wrapper.get('[data-testid="phase-f-verdict-heading"]').text()).toBe('Passed')
      wrapper.unmount()
    })

    it('recovers cleanly from retryable_failure scoring error via Try scoring again and maps assisted_result / excluded_result truthfully', async () => {
      let scoreAttempts = 0
      const client = createMockClient({
        scoreSubmission: vi.fn(async () => {
          scoreAttempts += 1
          if (scoreAttempts === 1) {
            return {
              version: LEARN_PHASE_F_PUBLIC_API_VERSION,
              status: 'retryable_failure',
              submissionId: SUBMISSION_ID,
              reasonCodes: ['provider_timeout'],
            }
          }
          return {
            version: LEARN_PHASE_F_PUBLIC_API_VERSION,
            status: 'scored',
            submissionId: SUBMISSION_ID,
            result: {
              attemptId: 'attempt_assisted',
              scorePercent: 90,
              thresholdPercent: 80,
              scoreCommittedAt: COMMITTED_AT,
              feedbackCodes: ['assisted_result'],
            },
          }
        }),
        getResponseState: vi.fn(async () => makeResponseState({
          work: {
            ...makeResponseState().work,
            result: {
              attemptId: 'attempt_assisted',
              scorePercent: 90,
              thresholdPercent: 80,
              scoreCommittedAt: COMMITTED_AT,
              feedbackCodes: ['assisted_result'],
            },
          },
        })),
      })

      const wrapper = mount(PhaseFGradedActivityEntry, {
        props: {
          assessmentOpportunityId: OPP_ID,
          opportunityMode: 'standard',
          enabled: true,
          checkingAccess: false,
          deliveredOptions: SERVER_KEYED_OPTIONS,
          client,
        },
      })
      await flushAsync()

      await wrapper.get('[data-testid="phase-f-choice-option-A"] input').trigger('change')
      await wrapper.get('[data-testid="phase-f-submit-button"]').trigger('click')
      await flushAsync()

      expect(wrapper.get('[data-testid="phase-f-study-bench"]').attributes('data-state')).toBe('retryable_error')
      expect(wrapper.get('[data-testid="phase-f-verdict-heading"]').text()).toBe('Scoring didn’t finish')

      await wrapper.get('[data-testid="phase-f-retry-scoring"]').trigger('click')
      await flushAsync()

      expect(wrapper.get('[data-testid="phase-f-study-bench"]').attributes('data-state')).toBe('scored_result')
      expect(wrapper.get('[data-testid="phase-f-verdict-heading"]').text()).toBe('Recorded as assisted')
      wrapper.unmount()

      // Excluded result with purged/unavailable evidence body
      const excludedClient = createMockClient({
        getAssessmentState: vi.fn(async () => makeAvailableState({ revision: 3, phase: 'invalid', submissionId: SUBMISSION_ID })),
        getResponseState: vi.fn(async () => makeResponseState({
          work: {
            ...makeResponseState().work,
            currentEligibility: 'excluded',
            validitySnapshot: {
              policyVersion: 'learn-v2.assessment-validity.v1',
              status: 'excluded',
              measurementEligible: false,
              masteryEligible: false,
              exclusionReasons: ['evidence_unavailable'],
            },
            body: { bodyAvailability: 'unavailable', reasonCode: 'evidence_unavailable' },
            result: {
              attemptId: 'attempt_excl',
              scorePercent: 0,
              thresholdPercent: 80,
              scoreCommittedAt: COMMITTED_AT,
              feedbackCodes: ['excluded_result'],
            },
          },
        })),
      })
      const exclWrapper = mount(PhaseFGradedActivityEntry, {
        props: {
          assessmentOpportunityId: OPP_ID,
          opportunityMode: 'standard',
          enabled: true,
          checkingAccess: false,
          deliveredOptions: SERVER_KEYED_OPTIONS,
          client: excludedClient,
        },
      })
      await flushAsync()
      expect(exclWrapper.get('[data-testid="phase-f-verdict-heading"]').text()).toBe('This check won’t count')
      expect(exclWrapper.get('[data-testid="phase-f-sealed-answer-primary"]').text()).toContain('unavailable')
      expect(exclWrapper.find('[data-testid="phase-f-feedback-pane"]').exists()).toBe(false)
      exclWrapper.unmount()
    })

    it('renders unavailable/expired state cleanly with Back to Today CTA', async () => {
      const client = createMockClient({
        getAssessmentState: vi.fn(async () => ({
          version: LEARN_PHASE_F_PUBLIC_API_VERSION,
          status: 'unavailable',
          reasonCodes: ['outside_window'],
        })),
      })

      const wrapper = mount(PhaseFGradedActivityEntry, {
        props: {
          assessmentOpportunityId: OPP_ID,
          opportunityMode: 'standard',
          enabled: true,
          checkingAccess: false,
          client,
        },
      })
      await flushAsync()

      expect(wrapper.get('[data-testid="phase-f-study-bench"]').attributes('data-state')).toBe('unavailable')
      expect(wrapper.get('[data-testid="phase-f-unavailable-state"]').text()).toContain('closed or expired')
      await wrapper.get('[data-testid="phase-f-back-today"]').trigger('click')
      expect(wrapper.emitted('leave')).toHaveLength(1)
      wrapper.unmount()
    })

    it('wipes hydrated state and device draft immediately on { status: "disabled" } or flag rollback (G-01, G-04)', async () => {
      const storageKey = buildLocalDraftStorageKey(OPP_ID, GRANT_ID, PROMPT_DIGEST)
      const client = createMockClient({
        acceptResponse: vi.fn(async () => ({
          kind: 'rejected',
          version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
          reasonCode: 'disabled',
        })),
      })

      const wrapper = mount(PhaseFGradedActivityEntry, {
        props: {
          assessmentOpportunityId: OPP_ID,
          opportunityMode: 'standard',
          enabled: true,
          checkingAccess: false,
          deliveredOptions: SERVER_KEYED_OPTIONS,
          client,
        },
      })
      await flushAsync()

      await wrapper.get('[data-testid="phase-f-choice-option-A"] input').trigger('change')
      await flushAsync(2)
      expect(window.sessionStorage.getItem(storageKey)).not.toBeNull()

      await wrapper.get('[data-testid="phase-f-submit-button"]').trigger('click')
      await flushAsync()

      // Immediately fail-closed with zero leaked prompt, options, or device draft
      expect(wrapper.get('[data-testid="phase-f-study-bench"]').attributes('data-state')).toBe('access_denied')
      expect(wrapper.find('[data-testid="phase-f-delivered-prompt"]').exists()).toBe(false)
      expect(wrapper.find('[data-testid="phase-f-keyed-fieldset"]').exists()).toBe(false)
      expect(window.sessionStorage.getItem(storageKey)).toBeNull()
      expect(wrapper.vm.controller.deliveredActivity.value).toBeNull()
      expect(wrapper.vm.controller.selectedOptionId.value).toBeNull()

      // Runtime flag flip true -> false unmounts cleanly with zero lingered DOM
      await wrapper.setProps({ enabled: false })
      await flushAsync(2)
      expect(wrapper.find('[data-testid="phase-f-study-bench"]').exists()).toBe(false)
      wrapper.unmount()
    })

    it('disables all interactive CTAs while checkingAccess is pending and rejects stale-epoch completions (G-06, G-08)', async () => {
      let resolveFirstState!: (value: unknown) => void
      const firstStatePromise = new Promise((resolveFn) => {
        resolveFirstState = resolveFn
      })
      let callCount = 0
      const client = createMockClient({
        getAssessmentState: vi.fn(async (args) => {
          callCount += 1
          if (callCount === 1) return await firstStatePromise
          return makeAvailableState({ assessmentOpportunityId: args.assessmentOpportunityId })
        }),
        getAssessment: vi.fn(async (args) => makeDeliveredKeyed({
          assessmentOpportunityId: args.assessmentOpportunityId,
          prompt: `Prompt for ${args.assessmentOpportunityId}`,
        })),
      })

      const wrapper = mount(PhaseFGradedActivityEntry, {
        props: {
          assessmentOpportunityId: OPP_ID,
          opportunityMode: 'standard',
          enabled: true,
          checkingAccess: true,
          deliveredOptions: SERVER_KEYED_OPTIONS,
          client,
        },
      })
      await flushAsync()

      // Pending checkingAccess fires zero reads and disables Leave
      expect(client.getAssessmentState).not.toHaveBeenCalled()
      expect(wrapper.get('[data-testid="phase-f-study-bench"]').attributes('data-state')).toBe('checking_access')
      expect(wrapper.get('[data-testid="phase-f-leave-button"]').attributes('disabled')).toBeDefined()
      const blocked = await wrapper.vm.controller.submitAnswer()
      expect(blocked).toEqual({ ok: false, reason: 'blocked' })

      // Release checkingAccess -> starts load for OPP_ID (in-flight)
      await wrapper.setProps({ checkingAccess: false })
      await flushAsync(2)
      expect(client.getAssessmentState).toHaveBeenCalledTimes(1)

      // Switch to OPP_B before OPP_ID resolves
      await wrapper.setProps({ assessmentOpportunityId: 'opp_phase_f_002' })
      await flushAsync()
      expect(wrapper.get('[data-testid="phase-f-delivered-prompt"]').text()).toBe('Prompt for opp_phase_f_002')

      // Now resolve stale OPP_ID response with disabled — MUST be ignored by controllerEpoch guard!
      resolveFirstState({ version: LEARN_PHASE_F_PUBLIC_API_VERSION, status: 'disabled', reasonCodes: ['disabled'] })
      await flushAsync()
      expect(wrapper.get('[data-testid="phase-f-study-bench"]').attributes('data-state')).toBe('entry_fresh')
      expect(wrapper.get('[data-testid="phase-f-delivered-prompt"]').text()).toBe('Prompt for opp_phase_f_002')
      wrapper.unmount()
    })

    it('wires real registered Convex function names through the default adapter without stubbed helpers (G-02)', async () => {
      const recorded: Array<{ kind: string, name: string, args: unknown }> = []
      const fakeConvex = {
        query: vi.fn(async (fnRef: unknown, args: unknown) => {
          const name = getFunctionName(fnRef as never)
          recorded.push({ kind: 'query', name, args })
          if (name === 'learnV2Assessments:getAssessmentState') return makeAvailableState({ revision: 2, phase: 'test_open' })
          if (name === 'learnV2Assessments:getAssessment') return makeDeliveredKeyed()
          if (name === 'learnV2Responses:getResponseState') return makeResponseState()
          if (name === 'learnV2Assessments:getPostSealTeaching') return makePostSealTeaching()
          if (name === 'learnV2PostSealTeaching:getPostSealCitationSource') return makeCitationSource()
          return null
        }),
        mutation: vi.fn(async (fnRef: unknown, args: unknown) => {
          const name = getFunctionName(fnRef as never)
          recorded.push({ kind: 'mutation', name, args })
          if (name === 'learnV2Mastery:acceptMasterySubmission') {
            return {
              kind: 'accepted',
              version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
              target: { assessmentOpportunityId: OPP_ID },
              submissionId: SUBMISSION_ID,
              acceptedAt: ACCEPTED_AT,
              revision: 3,
              phase: 'submitted_sealed',
              bodyAvailability: 'available',
            }
          }
          return null
        }),
        action: vi.fn(async (fnRef: unknown, args: unknown) => {
          const name = getFunctionName(fnRef as never)
          recorded.push({ kind: 'action', name, args })
          return {
            version: LEARN_PHASE_F_PUBLIC_API_VERSION,
            status: 'scored',
            submissionId: SUBMISSION_ID,
            result: {
              attemptId: 'attempt_001',
              scorePercent: 100,
              thresholdPercent: 80,
              scoreCommittedAt: COMMITTED_AT,
              feedbackCodes: ['pass'],
            },
          }
        }),
      }

      const Host = defineComponent({
        setup() {
          return () => h(PhaseFGradedActivityEntry, {
            assessmentOpportunityId: OPP_ID,
            opportunityMode: 'standard',
            enabled: true,
            checkingAccess: false,
            deliveredOptions: SERVER_KEYED_OPTIONS,
          })
        },
      })

      const wrapper = mount(Host, {
        global: {
          provide: {
            [CONVEX_INJECTION_KEY as symbol]: fakeConvex,
          },
        },
      })
      await flushAsync()
      await wrapper.get('[data-testid="phase-f-choice-option-A"] input').trigger('change')
      await wrapper.get('[data-testid="phase-f-submit-button"]').trigger('click')
      await flushAsync()
      await wrapper.get('[data-testid="phase-f-cite-inline-1"]').trigger('click')
      await flushAsync()

      const calledNames = recorded.map(call => call.name)
      expect(calledNames).toContain('learnV2Assessments:getAssessmentState')
      expect(calledNames).toContain('learnV2Assessments:getAssessment')
      expect(calledNames).toContain('learnV2Mastery:acceptMasterySubmission')
      expect(calledNames).toContain('learnV2Mastery:scoreMasterySubmission')
      expect(calledNames).toContain('learnV2Responses:getResponseState')
      expect(calledNames).toContain('learnV2Assessments:getPostSealTeaching')
      expect(calledNames).toContain('learnV2PostSealTeaching:getPostSealCitationSource')
      wrapper.unmount()

      // Also prove responseSlotId targets route directly to learnV2Responses:acceptResponse
      recorded.length = 0
      const slotConvex = {
        ...fakeConvex,
        mutation: vi.fn(async (fnRef: unknown, args: unknown) => {
          const name = getFunctionName(fnRef as never)
          recorded.push({ kind: 'mutation', name, args })
          return {
            kind: 'accepted',
            version: LEARN_V2_RESPONSE_CONTRACT_VERSION,
            target: { responseSlotId: 'slot_phase_f_001' },
            submissionId: SUBMISSION_ID,
            acceptedAt: ACCEPTED_AT,
            revision: 3,
            phase: 'submitted_sealed',
            bodyAvailability: 'available',
          }
        }),
      }
      const SlotHost = defineComponent({
        setup() {
          return () => h(PhaseFGradedActivityEntry, {
            assessmentOpportunityId: OPP_ID,
            responseSlotId: 'slot_phase_f_001',
            opportunityMode: 'standard',
            enabled: true,
            checkingAccess: false,
            deliveredOptions: SERVER_KEYED_OPTIONS,
          })
        },
      })
      const slotWrapper = mount(SlotHost, {
        global: {
          provide: {
            [CONVEX_INJECTION_KEY as symbol]: slotConvex,
          },
        },
      })
      await flushAsync()
      await slotWrapper.get('[data-testid="phase-f-choice-option-A"] input').trigger('change')
      await slotWrapper.get('[data-testid="phase-f-submit-button"]').trigger('click')
      await flushAsync()
      expect(recorded.map(call => call.name)).toContain('learnV2Responses:acceptResponse')
      slotWrapper.unmount()
    })

    it('handles throwing window.sessionStorage getters cleanly during draft helpers, hydration, and wipe (hardened browsers)', async () => {
      const originalDescriptor = Object.getOwnPropertyDescriptor(window, 'sessionStorage')
      Object.defineProperty(window, 'sessionStorage', {
        configurable: true,
        get() {
          throw new DOMException('Storage access blocked by browser privacy policy', 'SecurityError')
        },
      })

      try {
        const key = buildLocalDraftStorageKey(OPP_ID, GRANT_ID, PROMPT_DIGEST)
        expect(readPhaseFLocalDraft(key)).toBeNull()
        expect(() => writePhaseFLocalDraft(key, {
          format: 'numeric',
          selectedOptionId: null,
          numericText: '4.0',
          savedAt: Date.now(),
        })).not.toThrow()
        expect(() => clearPhaseFLocalDraft(key)).not.toThrow()
        expect(() => clearPhaseFLocalDraftsForOpportunity(OPP_ID)).not.toThrow()
        expect(() => clearAllPhaseFLocalDrafts()).not.toThrow()

        const client = createMockClient({
          getAssessment: vi.fn(async () => makeDeliveredNumeric()),
        })
        const wrapper = mount(PhaseFGradedActivityEntry, {
          props: {
            assessmentOpportunityId: OPP_ID,
            opportunityMode: 'standard',
            enabled: true,
            checkingAccess: false,
            client,
          },
        })
        await flushAsync()

        expect(wrapper.get('[data-testid="phase-f-study-bench"]').attributes('data-state')).toBe('entry_fresh')
        await wrapper.get('[data-testid="phase-f-numeric-input"]').setValue('4.0')
        await flushAsync(2)
        expect(wrapper.get('[data-testid="phase-f-commitment-echo"]').text()).toContain('4.0 mmol/L per min')
        expect(() => wrapper.vm.controller.wipeHydratedState('access_denied', 'disabled')).not.toThrow()
        await flushAsync(2)
        expect(wrapper.get('[data-testid="phase-f-study-bench"]').attributes('data-state')).toBe('access_denied')
        wrapper.unmount()
      }
      finally {
        if (originalDescriptor) {
          Object.defineProperty(window, 'sessionStorage', originalDescriptor)
        }
      }
    })

    it('opens authorized postSealTeaching.lesson on Open guided review in standard mode, moves focus, and strips guided review in test_only mode', async () => {
      const lessonPayload = {
        tier: 'T0',
        paragraphs: [
          'Reaction rate across a linear interval divides net product change by elapsed minutes.',
          'Subtract the starting concentration from the ending concentration before dividing by six minutes.',
        ],
        citations: [
          { sourceRef: 'src_lesson_notes_1', label: 'Enzyme kinetics lecture notes, Section 2' },
        ],
      }
      const client = createMockClient({
        getAssessmentState: vi.fn(async () => makeAvailableState({ revision: 3, phase: 'scored_fail', submissionId: SUBMISSION_ID })),
        getAssessment: vi.fn(async () => makeDeliveredNumeric({ phase: 'scored_fail' })),
        getResponseState: vi.fn(async () => makeResponseState({
          work: {
            ...makeResponseState().work,
            body: { bodyAvailability: 'available', payload: { kind: 'numeric', value: 6, unit: 'mmol/L per min' } },
            result: null,
          },
        })),
        scoreSubmission: vi.fn(async () => ({
          version: LEARN_PHASE_F_PUBLIC_API_VERSION,
          status: 'scored',
          submissionId: SUBMISSION_ID,
          result: {
            attemptId: 'attempt_review_1',
            scorePercent: 0,
            thresholdPercent: 80,
            scoreCommittedAt: COMMITTED_AT,
            feedbackCodes: ['needs_review'],
          },
        })),
        getPostSealTeaching: vi.fn(async () => makePostSealTeaching({ lesson: lessonPayload })),
      })

      // Standard mode: clicking Open guided review reveals authorized lesson + citations & moves focus to heading
      const standardWrapper = mount(PhaseFGradedActivityEntry, {
        attachTo: document.body,
        props: {
          assessmentOpportunityId: OPP_ID,
          opportunityMode: 'standard',
          enabled: true,
          checkingAccess: false,
          client,
        },
      })
      await flushAsync()

      expect(standardWrapper.find('[data-testid="phase-f-guided-review"]').exists()).toBe(false)
      expect(standardWrapper.get('[data-testid="phase-f-next-step-cta"]').text()).toBe('Open guided review')

      await standardWrapper.get('[data-testid="phase-f-next-step-cta"]').trigger('click')
      await flushAsync()

      expect(standardWrapper.find('[data-testid="phase-f-guided-review"]').exists()).toBe(true)
      const heading = standardWrapper.get('[data-testid="phase-f-guided-review-heading"]').element
      expect(document.activeElement).toBe(heading)
      const paragraphs = standardWrapper.findAll('[data-testid="phase-f-guided-review-paragraph"]')
      expect(paragraphs).toHaveLength(2)
      expect(paragraphs[0]!.text()).toContain('net product change by elapsed minutes')
      expect(standardWrapper.get('[data-testid="phase-f-lesson-source-toggle-1"]').text()).toContain('Enzyme kinetics lecture notes')
      expect(standardWrapper.text()).not.toMatch(/\bT[0-2]\b/)
      // Once guided review is open, CTA advances to Continue to next part
      expect(standardWrapper.get('[data-testid="phase-f-next-step-cta"]').text()).toBe('Continue to next part')
      standardWrapper.unmount()

      // Standard mode when lesson is null: calm unavailable notice renders
      const noLessonClient = createMockClient({
        getAssessmentState: vi.fn(async () => makeAvailableState({ revision: 3, phase: 'scored_fail', submissionId: SUBMISSION_ID })),
        getAssessment: vi.fn(async () => makeDeliveredNumeric({ phase: 'scored_fail' })),
        getResponseState: vi.fn(async () => makeResponseState({
          work: { ...makeResponseState().work, body: { bodyAvailability: 'available', payload: { kind: 'numeric', value: 6, unit: 'mmol/L per min' } }, result: null },
        })),
        scoreSubmission: vi.fn(async () => ({
          version: LEARN_PHASE_F_PUBLIC_API_VERSION,
          status: 'scored',
          submissionId: SUBMISSION_ID,
          result: { attemptId: 'attempt_review_2', scorePercent: 0, thresholdPercent: 80, scoreCommittedAt: COMMITTED_AT, feedbackCodes: ['needs_review'] },
        })),
        getPostSealTeaching: vi.fn(async () => makePostSealTeaching({ lesson: null })),
      })
      const unavailableLessonWrapper = mount(PhaseFGradedActivityEntry, {
        props: {
          assessmentOpportunityId: OPP_ID,
          opportunityMode: 'standard',
          enabled: true,
          checkingAccess: false,
          client: noLessonClient,
        },
      })
      await flushAsync()
      await unavailableLessonWrapper.get('[data-testid="phase-f-next-step-cta"]').trigger('click')
      await flushAsync()
      expect(unavailableLessonWrapper.get('[data-testid="phase-f-guided-review-unavailable"]').text()).toContain('isn’t available')
      unavailableLessonWrapper.unmount()

      // Test-only mode: guided review is strictly absent and cannot be opened
      const testOnlyWrapper = mount(PhaseFGradedActivityEntry, {
        props: {
          assessmentOpportunityId: OPP_ID,
          opportunityMode: 'test_only',
          enabled: true,
          checkingAccess: false,
          client,
        },
      })
      await flushAsync()
      expect(testOnlyWrapper.vm.controller.postSealLesson.value).toBeNull()
      expect(testOnlyWrapper.get('[data-testid="phase-f-next-step-cta"]').text()).toBe('Return to Today')
      await testOnlyWrapper.vm.controller.openGuidedReview()
      await flushAsync()
      expect(testOnlyWrapper.find('[data-testid="phase-f-guided-review"]').exists()).toBe(false)
      testOnlyWrapper.unmount()
    })

    it('enforces strict Phase F admission in TodaySession (zero diversion of bounded_rubric/formative/missing-options) and advances cleanly on Continue to next part', async () => {
      const stubConvex = {
        query: vi.fn(async () => null),
        mutation: vi.fn(async () => ({})),
        action: vi.fn(async () => ({})),
        onUpdate: vi.fn(() => () => {}),
        watchQuery: vi.fn(() => ({
          onUpdate: () => () => {},
          localQueryResult: () => undefined,
        })),
      }
      const stubs = {
        LearnV2MeasurementTodayCheckHeader: true,
        LearnV2MeasurementTodayChecks: true,
        LearnV2TodayPlanNotice: true,
        LearnOpenCheckNotice: true,
      }
      const candidate = {
        studySessionId: 'sess_phase_f_001',
        status: 'ready',
        assessmentOpportunityId: OPP_ID,
        sessionRevision: 1,
        contentRevision: 1,
        planRecordRevision: 1,
        blueprintRecordRevision: 1,
        objectiveTitle: 'Explain enzyme temperature dynamics',
        estimatedMinutes: 15,
        scheduledStartAt: ACCEPTED_AT,
        timezone: 'UTC',
        reason: 'today',
        progress: { retained: 0, independent: 0, total: 1 },
      }

      // 1. Default off-mode: real LEARN_PHASE_F_GRADED_ACTIVITY_ENTRY_ENABLED === false stays 100% off even when projection prop is passed
      const OffTodaySession = (await import('~/components/learn-v2/TodaySession.vue')).default
      const offWrapper = mount(OffTodaySession, {
        props: {
          candidate,
          phaseFGradedActivity: {
            enabled: true,
            format: 'numeric',
            assessmentOpportunityId: OPP_ID,
            opportunityMode: 'standard',
            client: createMockClient() as unknown as Record<string, unknown>,
            component: markRaw(PhaseFGradedActivityEntry),
          },
        },
        global: { provide: { [CONVEX_INJECTION_KEY as symbol]: stubConvex }, stubs },
      })
      await flushAsync(2)
      expect(offWrapper.find('[data-testid="phase-f-study-bench"]').exists()).toBe(false)
      expect(offWrapper.find('[data-testid="learn-v2-session"]').exists()).toBe(true)
      offWrapper.unmount()

      // 2. Enabled entry seam: test strict admission gating + Continue to next part + Open guided review
      vi.resetModules()
      vi.doMock('~/lib/learn-phase-f-graded-activity-entry', () => ({
        LEARN_PHASE_F_GRADED_ACTIVITY_ENTRY_ENABLED: true,
        PhaseFGradedActivityEntry: markRaw(PhaseFGradedActivityEntry),
      }))
      try {
        const EnabledTodaySession = (await import('~/components/learn-v2/TodaySession.vue')).default

        // 2a. Ordinary bounded_rubric / formative session with candidate.assessmentOpportunityId MUST NOT divert
        const ordinaryWrapper = mount(EnabledTodaySession, {
          props: { candidate },
          global: { provide: { [CONVEX_INJECTION_KEY as symbol]: stubConvex }, stubs },
        })
        await flushAsync(2)
        expect(ordinaryWrapper.find('[data-testid="phase-f-study-bench"]').exists()).toBe(false)
        expect(ordinaryWrapper.find('[data-testid="learn-v2-session"]').exists()).toBe(true)
        ordinaryWrapper.unmount()

        // 2b. Unsupported bounded_rubric format MUST stay on existing TodaySession path
        const boundedWrapper = mount(EnabledTodaySession, {
          props: {
            candidate,
            phaseFGradedActivity: {
              enabled: true,
              format: 'bounded_rubric' as never,
              assessmentOpportunityId: OPP_ID,
              opportunityMode: 'standard',
              client: createMockClient() as unknown as Record<string, unknown>,
              component: markRaw(PhaseFGradedActivityEntry),
            },
          },
          global: { provide: { [CONVEX_INJECTION_KEY as symbol]: stubConvex }, stubs },
        })
        await flushAsync(2)
        expect(boundedWrapper.find('[data-testid="phase-f-study-bench"]').exists()).toBe(false)
        expect(boundedWrapper.find('[data-testid="learn-v2-session"]').exists()).toBe(true)
        boundedWrapper.unmount()

        // 2c. single_choice without frozen deliveredOptions (>= 2 unique) MUST fail closed to existing TodaySession path
        for (const badOptions of [null, [], [{ optionId: 'only_one', text: 'Only option' }], [{ optionId: 'dup', text: 'A' }, { optionId: 'dup', text: 'B' }]]) {
          const badChoiceWrapper = mount(EnabledTodaySession, {
            props: {
              candidate,
              phaseFGradedActivity: {
                enabled: true,
                format: 'single_choice',
                assessmentOpportunityId: OPP_ID,
                opportunityMode: 'standard',
                deliveredOptions: badOptions,
                client: createMockClient() as unknown as Record<string, unknown>,
                component: markRaw(PhaseFGradedActivityEntry),
              },
            },
            global: { provide: { [CONVEX_INJECTION_KEY as symbol]: stubConvex }, stubs },
          })
          await flushAsync(2)
          expect(badChoiceWrapper.find('[data-testid="phase-f-study-bench"]').exists()).toBe(false)
          expect(badChoiceWrapper.find('[data-testid="learn-v2-session"]').exists()).toBe(true)
          badChoiceWrapper.unmount()
        }

        // 2d. Valid single_choice projection with >= 2 frozen options admits Phase F and Continue to next part exits the completed bench + emits continueNext!
        const scoredClient = createMockClient({
          getAssessmentState: vi.fn(async () => makeAvailableState({ revision: 3, phase: 'scored_pass', submissionId: SUBMISSION_ID })),
          getResponseState: vi.fn(async () => makeResponseState({ work: { ...makeResponseState().work, result: null } })),
        })
        const admittedWrapper = mount(EnabledTodaySession, {
          props: {
            candidate,
            phaseFGradedActivity: {
              enabled: true,
              format: 'single_choice',
              assessmentOpportunityId: OPP_ID,
              opportunityMode: 'standard',
              subjectTitle: 'Biology 201',
              sessionTitle: 'Explain enzyme temperature dynamics',
              activityTitle: 'Enzyme activity across temperatures',
              deliveredOptions: SERVER_KEYED_OPTIONS,
              client: scoredClient as unknown as Record<string, unknown>,
              component: markRaw(PhaseFGradedActivityEntry),
            },
          },
          global: { provide: { [CONVEX_INJECTION_KEY as symbol]: stubConvex }, stubs },
        })
        await flushAsync()
        expect(admittedWrapper.find('[data-testid="phase-f-study-bench"]').exists()).toBe(true)
        expect(admittedWrapper.get('[data-testid="phase-f-next-step-cta"]').text()).toBe('Continue to next part')

        await admittedWrapper.get('[data-testid="phase-f-next-step-cta"]').trigger('click')
        await flushAsync(2)
        expect(admittedWrapper.emitted('continueNext')).toHaveLength(1)
        expect(admittedWrapper.emitted('completed')).toBeUndefined()
        // Completed graded bench closes immediately, revealing the rest of TodaySession
        expect(admittedWrapper.find('[data-testid="phase-f-study-bench"]').exists()).toBe(false)
        expect(admittedWrapper.find('[data-testid="learn-v2-session"]').exists()).toBe(true)
        admittedWrapper.unmount()

        // 2d-server. single_choice with deliveredOptions omitted (undefined) admits Phase F so server getAssessment supplies deliveredOptions
        const serverSuppliedClient = createMockClient({
          getAssessment: vi.fn(async () => makeDeliveredKeyed({ deliveredOptions: SERVER_KEYED_OPTIONS })),
        })
        const serverAdmittedWrapper = mount(EnabledTodaySession, {
          props: {
            candidate,
            phaseFGradedActivity: {
              enabled: true,
              format: 'single_choice',
              assessmentOpportunityId: OPP_ID,
              opportunityMode: 'standard',
              client: serverSuppliedClient as unknown as Record<string, unknown>,
              component: markRaw(PhaseFGradedActivityEntry),
            },
          },
          global: { provide: { [CONVEX_INJECTION_KEY as symbol]: stubConvex }, stubs },
        })
        await flushAsync()
        expect(serverAdmittedWrapper.find('[data-testid="phase-f-study-bench"]').exists()).toBe(true)
        expect(serverAdmittedWrapper.get('[data-testid="phase-f-study-bench"]').attributes('data-state')).toBe('entry_fresh')
        expect(serverAdmittedWrapper.get('[data-testid="phase-f-choice-option-A"]').text()).toContain('loses its folded active site')
        serverAdmittedWrapper.unmount()

        // 2e. Open guided review inside TodaySession opens lesson in place and NEVER fires no-op completed or continueNext!
        const reviewClient = createMockClient({
          getAssessmentState: vi.fn(async () => makeAvailableState({ revision: 3, phase: 'scored_fail', submissionId: SUBMISSION_ID })),
          getAssessment: vi.fn(async () => makeDeliveredNumeric({ phase: 'scored_fail' })),
          getResponseState: vi.fn(async () => makeResponseState({
            work: { ...makeResponseState().work, body: { bodyAvailability: 'available', payload: { kind: 'numeric', value: 6, unit: 'mmol/L per min' } }, result: null },
          })),
          scoreSubmission: vi.fn(async () => ({
            version: LEARN_PHASE_F_PUBLIC_API_VERSION,
            status: 'scored',
            submissionId: SUBMISSION_ID,
            result: { attemptId: 'attempt_parent_review', scorePercent: 0, thresholdPercent: 80, scoreCommittedAt: COMMITTED_AT, feedbackCodes: ['needs_review'] },
          })),
          getPostSealTeaching: vi.fn(async () => makePostSealTeaching({
            lesson: {
              tier: 'T0',
              paragraphs: ['Compare the net concentration change over the full six-minute interval.'],
              citations: [{ sourceRef: 'src_bio_notes_1', label: 'Biology notes: Reaction rates' }],
            },
          })),
        })
        const reviewWrapper = mount(EnabledTodaySession, {
          props: {
            candidate,
            phaseFGradedActivity: {
              enabled: true,
              format: 'numeric',
              assessmentOpportunityId: OPP_ID,
              opportunityMode: 'standard',
              client: reviewClient as unknown as Record<string, unknown>,
              component: markRaw(PhaseFGradedActivityEntry),
            },
          },
          global: { provide: { [CONVEX_INJECTION_KEY as symbol]: stubConvex }, stubs },
        })
        await flushAsync()
        expect(reviewWrapper.get('[data-testid="phase-f-next-step-cta"]').text()).toBe('Open guided review')
        await reviewWrapper.get('[data-testid="phase-f-next-step-cta"]').trigger('click')
        await flushAsync()
        expect(reviewWrapper.emitted('completed')).toBeUndefined()
        expect(reviewWrapper.emitted('continueNext')).toBeUndefined()
        expect(reviewWrapper.get('[data-testid="phase-f-guided-review"]').text()).toContain('net concentration change')
        reviewWrapper.unmount()
      }
      finally {
        vi.doUnmock('~/lib/learn-phase-f-graded-activity-entry')
        vi.resetModules()
      }
    }, 30_000)

    it('advances cleanly out of the completed session in app/pages/app/learn/today.vue on continue-next while preserving ordinary completed behavior', async () => {
      todayRouteState.active = true
      todayRouteAllowedRef.value = true
      todayRouteCheckingRef.value = false
      todayRouteDataRef.value = {
        status: 'ready',
        sessionId: 'session_phase_f_1',
        sessionRevision: 1,
        content: { revision: 2 },
        plan: { recordRevision: 3, blueprintRecordRevision: 4 },
        objective: { title: 'Enzyme activity check', estimatedMinutes: 12 },
        scheduledStartAt: ACCEPTED_AT,
        timezone: 'UTC',
      }

      try {
        const TodayPage = (await import('~/pages/app/learn/today.vue')).default
        const wrapper = await mountSuspended(TodayPage, {
          global: {
            stubs: {
              LearnV2TodaySession: {
                props: ['candidate'],
                emits: ['started', 'completed', 'continueNext', 'leave'],
                template: `
                  <section data-testid="today-session-parent-stub">
                    <h1 data-testid="today-session-stub-title">{{ candidate.objectiveTitle }}</h1>
                    <button type="button" data-testid="today-stub-start" @click="$emit('started')">Start</button>
                    <button type="button" data-testid="today-stub-completed" @click="$emit('completed')">Completed</button>
                    <button type="button" data-testid="today-stub-continue-next" @click="$emit('continueNext')">Continue next</button>
                  </section>
                `,
              },
              LearnV2CalendarProjectionCard: {
                props: ['studySessionId', 'scheduledStartAt'],
                template: '<section data-testid="today-calendar-stub">{{ studySessionId }}</section>',
              },
            },
          },
        })
        await flushAsync()

        expect(wrapper.get('[data-testid="today-session-stub-title"]').text()).toBe('Enzyme activity check')

        // Start session -> today query advances to next session in queue
        await wrapper.get('[data-testid="today-stub-start"]').trigger('click')
        await flushAsync(2)
        todayRouteDataRef.value = {
          status: 'ready',
          sessionId: 'session_phase_f_2',
          sessionRevision: 1,
          content: { revision: 1 },
          plan: { recordRevision: 3, blueprintRecordRevision: 4 },
          objective: { title: 'Next planned study block', estimatedMinutes: 15 },
          scheduledStartAt: ACCEPTED_AT + 3_600_000,
          timezone: 'UTC',
        }
        await flushAsync(2)

        // Ordinary @completed keeps the active session locked on session_1
        await wrapper.get('[data-testid="today-stub-completed"]').trigger('click')
        await flushAsync(2)
        expect(wrapper.get('[data-testid="today-session-stub-title"]').text()).toBe('Enzyme activity check')

        // Phase F @continue-next exits the completed graded bench and advances cleanly to session_2!
        await wrapper.get('[data-testid="today-stub-continue-next"]').trigger('click')
        await flushAsync(2)
        expect(wrapper.get('[data-testid="today-session-stub-title"]').text()).toBe('Next planned study block')
        expect(wrapper.get('[data-testid="today-calendar-stub"]').text()).toBe('session_phase_f_2')

        // And when Today queue is now empty, @continue-next transitions cleanly to learn-v2-today-empty
        await wrapper.get('[data-testid="today-stub-start"]').trigger('click')
        await flushAsync(2)
        todayRouteDataRef.value = { status: 'empty' }
        await flushAsync(2)
        await wrapper.get('[data-testid="today-stub-continue-next"]').trigger('click')
        await flushAsync(2)
        expect(wrapper.find('[data-testid="today-session-parent-stub"]').exists()).toBe(false)
        expect(wrapper.get('[data-testid="learn-v2-today-empty"]').text()).toContain('Nothing is scheduled for today.')
        wrapper.unmount()
      }
      finally {
        todayRouteState.active = false
        todayRouteDataRef.value = null
      }
    }, 30_000)
  })
})
