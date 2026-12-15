import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { defineComponent, h, markRaw, nextTick } from 'vue'
import { mount } from '@vue/test-utils'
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
  containsLearnStandard20Leak,
  createPhaseFAbortError,
  createPhaseFIdempotencyKey,
  isPhaseFAbortError,
  parseDeclaredStimulus,
  projectDeliveredAssessmentDto,
  projectPostSealCitationSourceDto,
  projectPostSealTeachingDto,
  projectResponseStateDto,
  scanClientStateForStandard20Leaks,
  validatePhaseFKeyedSelection,
  validatePhaseFNumericInput,
  writePhaseFLocalDraft,
  type PhaseFServerOptionInput,
} from '~/utils/learn-phase-f-graded-activity'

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

      // Expand citation first time -> shows excerpt; collapse & re-expand after withdrawal -> wipes excerpt fail-closed (G-01)
      await wrapper.get('[data-testid="phase-f-source-toggle-1"]').trigger('click')
      await flushAsync()
      expect(wrapper.get('[data-testid="phase-f-citation-passage"]').text()).toContain('collision frequency')

      await wrapper.get('[data-testid="phase-f-source-toggle-1"]').trigger('click')
      await flushAsync(2)
      await wrapper.get('[data-testid="phase-f-source-toggle-1"]').trigger('click')
      await flushAsync()
      expect(wrapper.get('[data-testid="phase-f-citation-withdrawn"]').text()).toContain('withdrawn or changed')
      expect(wrapper.get('[data-testid="phase-f-citation-passage"]').text()).not.toContain('collision frequency')

      await wrapper.get('[data-testid="phase-f-next-step-cta"]').trigger('click')
      expect(wrapper.emitted('open-review')).toHaveLength(1)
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

    it('polls scoring_pending on an epoch-scoped timer and settles cleanly to scored_result (Learn Standards #14 & #15)', async () => {
      vi.useFakeTimers()
      let responseCalls = 0
      const client = createMockClient({
        scoreSubmission: vi.fn(async () => ({
          version: LEARN_PHASE_F_PUBLIC_API_VERSION,
          status: 'scoring_pending',
          submissionId: SUBMISSION_ID,
          reasonCodes: [],
        })),
        getAssessmentState: vi.fn(async () => {
          if (responseCalls >= 2) {
            return makeAvailableState({ revision: 3, phase: 'scored_pass', submissionId: SUBMISSION_ID })
          }
          return makeAvailableState({ revision: 2, phase: 'test_open' })
        }),
        getResponseState: vi.fn(async () => {
          responseCalls += 1
          if (responseCalls < 2) {
            return makeResponseState({
              work: { ...makeResponseState().work, result: null },
            })
          }
          return makeResponseState()
        }),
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

    it('stays 100% absent in TodaySession default off-mode and mounts cleanly when enabled via the explicit TodaySession seam', async () => {
      const TodaySession = (await import('~/components/learn-v2/TodaySession.vue')).default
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

      const offWrapper = mount(TodaySession, {
        props: { candidate },
        global: {
          provide: {
            [CONVEX_INJECTION_KEY as symbol]: stubConvex,
          },
          stubs: {
            LearnV2MeasurementTodayCheckHeader: true,
            LearnV2MeasurementTodayChecks: true,
            LearnV2TodayPlanNotice: true,
            LearnOpenCheckNotice: true,
          },
        },
      })
      await flushAsync(2)
      expect(offWrapper.find('[data-testid="phase-f-study-bench"]').exists()).toBe(false)
      expect(offWrapper.find('[data-testid="learn-v2-session"]').exists()).toBe(true)
      offWrapper.unmount()

      const client = createMockClient()
      const onWrapper = mount(TodaySession, {
        props: {
          candidate,
          phaseFGradedActivity: {
            enabled: true,
            assessmentOpportunityId: OPP_ID,
            opportunityMode: 'standard',
            subjectTitle: 'Biology 201',
            sessionTitle: 'Explain enzyme temperature dynamics',
            activityTitle: 'Enzyme activity across temperatures',
            deliveredOptions: SERVER_KEYED_OPTIONS,
            client: client as unknown as Record<string, unknown>,
            component: markRaw(PhaseFGradedActivityEntry),
          },
        },
        global: {
          provide: {
            [CONVEX_INJECTION_KEY as symbol]: stubConvex,
          },
          stubs: {
            LearnV2MeasurementTodayCheckHeader: true,
            LearnV2MeasurementTodayChecks: true,
            LearnV2TodayPlanNotice: true,
            LearnOpenCheckNotice: true,
          },
        },
      })
      await flushAsync()
      expect(onWrapper.find('[data-testid="phase-f-study-bench"]').exists()).toBe(true)
      expect(onWrapper.find('[data-testid="learn-v2-session"]').exists()).toBe(false)
      onWrapper.unmount()
    })
  })
})
