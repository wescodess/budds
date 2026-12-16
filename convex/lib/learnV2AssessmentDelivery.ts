import { normalizedInstructionalCaseFingerprint, pilotCheckSeparationStatus, readPilotSessionProofs, resolveArtifactLineageForOwner } from './learnV2ArtifactLineage'
import { getLearnSession } from './learnV2SessionStates'
import { SEPARATION_VERIFICATION_INCOMPLETE } from './learnV2SeparationPolicy'
import { hasStoredPilotScope, withPilotMembership } from './learnV2PilotBoundary'
import { readPilotCheckDisposition, retainPilotStimulusExposure, stimulusExposureHash } from './learnV2PilotStimulusExposure'
import { closePilotCheckForSeparation, recordPilotCheckDenial } from './learnV2MeasurementDueWork'
import { recordPilotDeliveryDenial, recordPilotDeliveryInterruption } from './learnV2PilotCheckDisposition'
import { hasPilotDeliveryWitness, recordPilotDeliveryWitness } from './learnV2PilotDeliveryWindow'
import { retainLearnAssessmentPlanPin } from './learnV2PlanPins'
import { MeasurementItemBoundsError } from '../../shared/learn-v2-measurement-item-limits'
import { LearnScoringInputError } from '../../shared/learn-v2-errors'
import { readLearnAssessmentScoringInput } from './learnV2AssessmentScoringInput'
import { measurementReadContext } from './learnV2MeasurementReadContext'
import { ZodError } from 'zod'
import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import { isLegacyOpportunityChainAllowed, requireOwnedResponseTarget, requireResponseTargetForOwner } from './learnV2PublicAccess'
import {
  disabledLearnV2Result, grantAssessmentDeliverySchema, LEARN_V2_PUBLIC_API_VERSION, parsePublicLearnRequest,
  type LearnV2AssessmentDelivery, type LearnV2AssessmentState, type LearnV2DeliveryGrant,
} from './learnV2PublicContract'
import { resolveAssessmentDisclosureContextForOwner } from './learnV2AssessmentDisclosure'
import {
  getValidatedMeasurementFamily,
  measurementCanonical,
  requireMeasurementCapability,
  verifyInstructionalNoveltyBinding,
  MeasurementValidationError,
} from './learnV2MeasurementItems'
import { measurementCaseExposed, measurementItemReason, measurementPromptMatches, measurementScopeReason, writeMeasurementOpportunityFact } from './learnV2Measurement'
import { getFrozenLearnMeasurementProtocol, matchesLearnMeasurementWindowPolicy } from './learnV2MeasurementAssignment'
import { getScopedMasteryRecord } from './learnV2MasteryScope'
import { readLearnV2ContentEvidenceSources } from './learnV2ContentEvidenceReady'
import { privacyDigest } from './learnV2ResponsePrivacy'
import { LEARN_MEASUREMENT_CAPABILITIES, LEARN_MEASUREMENT_STORAGE_VERSION } from '../../shared/learn-v2-measurement-storage-manifest'
import {
  HAS_PHASE_E_CAPABILITIES,
  LEARN_PHASE_E_CAPABILITIES,
} from '../../shared/learn-phase-e-capabilities'
import { evaluatePhaseEMasteryLadderDeliveryGate } from './learnV2MasteryLadder'
import {
  doesLearnAssessmentPurposeMatchPins, isLearnAssessmentTestOnly, isLearnRetainedPromotionTimeEligible,
  learnAssessmentPurposeSchema, resolveLearnAssessmentCapabilities, LEARN_V2_DELAYED_CHECK_VERSION,
} from '../../shared/learn-v2-delayed-check'
import {
  LEARN_DELIVERED_OPTIONS_MIN, hasServerIssuedDeliveredOptionIds, learnAssessmentPinsSchema,
  learnDeliveredOptionsSchema, learnMeasurementItemPinsSchema, learnScorerBindingSchema, learnAssessmentBoundSurface,
  type LearnDeliveredOption,
} from '../../shared/learn-v2-measurement'
import { LEARN_V2_RESPONSE_DELIVERY_PINS_VERSION } from '../../shared/learn-v2-responses'
import { LEARN_V2_ASSESSMENT_DISCLOSURE_VERSION, projectDeliveredAssessment } from '../../shared/learn-v2-assessment-disclosure'
import { detectMeasurementDeliveredOptionsLeak, detectPrivateRubricEcho } from '../../shared/learn-v2-rubric-echo-guard'
import { invalidateTodayAuthority, readTodayAdmission, transitionTodayAdmission, usesTodayAdmission } from './learnV2TodayAdmission'
import { relevantOpenLearnCheck } from './learnV2HelpAdmission'
import { requireAuth } from './auth'
import { isLegacyTeachingAllowed } from './learnV2TeachingLegacyGuard'
import { LearnTeachingUnavailableError, requireTreatmentTeachingRef, sameStoredTeachingRef } from './learnV2TeachingErrors'
import type { StoredLearnTeachingExecutionRef } from './learnV2TeachingExecution'
import type { AnyTeachingTxGuard } from './learnV2TeachingSlice5Guards'

type ReadCtx = QueryCtx | MutationCtx
type Flow = 'today' | 'canvas'
const command = 'grantAssessmentDelivery'
const PHASE_E_DELAYED_CHECK_ELIGIBILITY_POLICY_VERSION = 'learn-v2.phase-e-delayed-check.v1'
const PHASE_E_DELAYED_CHECK_PROTOCOL_VERSION = 'learn-v2.phase-e-mastery-ladder.v1'
const provenance = (flow: Flow) => `learn-v2.assessment-delivery.${flow}.v1`
const unavailable = (reasonCode: string) => ({ version: LEARN_V2_PUBLIC_API_VERSION, status: 'unavailable' as const, reasonCodes: [reasonCode] })

async function deliveryAuthority(ctx: ReadCtx, userId: string, id: Id<'learnAssessmentOpportunities'>, flow: Flow,
  onOpenAdmission?: () => void, verifiedOwner = false, onPilotTarget?: (row: Doc<'learnAssessmentOpportunities'>) => void,
  teachingGuard?: AnyTeachingTxGuard) {
  ctx = measurementReadContext(ctx, userId)
  if (!teachingGuard && LEARN_MEASUREMENT_CAPABILITIES.responses) {
    const row = await ctx.db.get(id)
    if (row?.userId === userId && !isLegacyTeachingAllowed([row.teachingExecutionRef])) throw new Error('Assessment is unavailable')
    if (row?.userId === userId && !row.submissionId && await usesTodayAdmission(ctx, row)) {
      if (!verifiedOwner && await requireAuth(ctx) !== userId) throw new Error('Assessment is unavailable')
      if (!await isLegacyOpportunityChainAllowed(ctx, row)) throw new Error('Assessment is unavailable')
      if (row.todayAdmission === 'open') onOpenAdmission?.()
      const { entry, reason } = await readTodayAdmission(ctx, userId, row)
      const deny = (reasonCode: string) => ({ row, reasonCode, context: null, assignment: null, studyCase: null })
      if (!entry) return deny(reason ?? 'assessment_unavailable')
      if (entry.surface !== flow) return deny('flow_mismatch')
      const purpose = learnAssessmentPurposeSchema.parse(row.purpose)
      if (row.assessmentPins.kind !== 'measurement') return deny('pins_mismatch')
      const pins = row.assessmentPins.itemPins
      const exposure = entry.grantId ? await ctx.db.get(entry.grantId) : null
      if (exposure && !isLegacyTeachingAllowed([exposure.teachingExecutionRef])) return deny('assessment_unavailable')
      const grant = exposure && (exposure.status === 'granted' || exposure.status === 'acknowledged') ? {
        policyVersion: LEARN_V2_ASSESSMENT_DISCLOSURE_VERSION, deliveryGrantId: exposure._id, assessmentOpportunityId: row._id,
        identity: { kind: 'measurement' as const, itemId: pins.itemId, itemRevision: pins.itemRevision, promptDigest: pins.promptDigest },
        projectionDigest: exposure.projectionDigest, grantedAt: exposure.serverTime, status: exposure.status,
      } : null
      return { row, reasonCode: null, assignment: null, studyCase: null, context: {
        version: LEARN_V2_ASSESSMENT_DISCLOSURE_VERSION, owned: true, accessAvailable: true, evidenceAvailable: true, pinsMatch: true, grant,
        lifecycle: { version: LEARN_V2_DELAYED_CHECK_VERSION, assessmentOpportunityId: row._id, revision: row.revision, purpose,
          phase: row.phase, deliveryGrantId: row.deliveryGrantId ?? null, submissionId: null, authoritativeAttemptId: null,
          acceptedAt: null, checkSequence: row.checkSequence },
      } }
    }
  }
  const readTarget = verifiedOwner ? requireResponseTargetForOwner : requireOwnedResponseTarget
  const target = await readTarget(ctx, userId, { assessmentOpportunityId: id }, row => {
    if ('todayAdmission' in row && row.todayAdmission === 'open') onOpenAdmission?.()
    if ('assessmentPins' in row && hasStoredPilotScope(row)) onPilotTarget?.(row)
  }, teachingGuard)
  if (!('assessmentPins' in target)) {
    if (teachingGuard) throw new LearnTeachingUnavailableError()
    throw new Error('Assessment is unavailable')
  }
  const row = target
  const teachingRef: StoredLearnTeachingExecutionRef | undefined = teachingGuard
    ? requireTreatmentTeachingRef(teachingGuard, {
        rawRefs: [row.teachingExecutionRef],
        pilotAllows: !hasStoredPilotScope(row),
        surface: flow === 'canvas' ? 'canvas' : 'other',
      })
    : undefined
  const deny = (reasonCode: string) => ({ row, reasonCode, context: null, teachingRef })
  if (!LEARN_MEASUREMENT_CAPABILITIES.responses) return deny('disabled')
  if (row.pilotLearnerCancelledAt !== undefined) return deny('assessment_unavailable')
  const purpose = learnAssessmentPurposeSchema.safeParse(row.purpose)
  const pins = learnAssessmentPinsSchema.safeParse(row.assessmentPins)
  if (!purpose.success || !pins.success || !learnScorerBindingSchema.safeParse(row.scoringBinding).success
    || !doesLearnAssessmentPurposeMatchPins(purpose.data, pins.data)) return deny('pins_mismatch')
  const assignment = row.assignmentId ? await ctx.db.get(row.assignmentId) : null
  const canvas = row.contextPins.kind === 'session' ? row.contextPins.canvas : undefined
  const explicit = assignment?.checkSurface || row.contextPins.kind !== 'calibration' && row.contextPins.checkSurface
  const boundFlow = explicit ? learnAssessmentBoundSurface(assignment?.status === 'admitted' ? assignment : null, row.contextPins)
    : assignment?.status === 'admitted' ? assignment.flow === 'v2_canvas' ? 'canvas' : 'today' : canvas ? 'canvas' : 'today'
  if (flow !== boundFlow || canvas && flow !== 'canvas') return deny('flow_mismatch')
  if (row.contextPins.kind !== 'calibration') {
    const reason = await measurementScopeReason(ctx, userId, row, undefined, false, teachingGuard)
    if (reason) return deny(reason)
  }
  if (assignment?.status === 'admitted') {
    const separation = await pilotCheckSeparationStatus(ctx, userId, row)
    if (separation === 'incomplete') return deny(SEPARATION_VERIFICATION_INCOMPLETE)
    if (separation === 'unavailable') return { ...deny('evidence_unavailable'), separationLost: assignment }
  }
  if (row.purpose.kind === 'independent_application' && row.assessmentPins.kind === 'session_application' && row.contextPins.kind === 'session') {
    const contentId = row.contextPins.sessionContentId
    if (hasStoredPilotScope(row)) {
      const content = await ctx.db.get(contentId)
      const proofs = content ? await readPilotSessionProofs(ctx, userId, content) : null
      if (proofs === 'incomplete') return deny(SEPARATION_VERIFICATION_INCOMPLETE)
      if (!proofs) return deny('evidence_unavailable')
    }
    const session = await getLearnSession(ctx, row.contextPins.studySessionId)
    if (session?.userId === userId && session.canvasColdCheckId) {
      const cold = await ctx.db.get(session.canvasColdCheckId)
      if (!cold || cold.userId !== userId || cold.purpose.kind !== 'measurement_cold'
        || !cold.submissionId || !cold.deliveryGrantId
        || ['cancelled', 'abandoned', 'invalid'].includes(cold.phase)
        || cold.evidenceStatus !== 'available' || cold.invalidatedAt !== undefined) return deny('evidence_unavailable')
      if (hasStoredPilotScope(row) !== hasStoredPilotScope(cold)) return deny('pins_mismatch')
      if (!teachingGuard) {
        if (!isLegacyTeachingAllowed([cold.teachingExecutionRef])) return deny('pins_mismatch')
      } else {
        requireTreatmentTeachingRef(teachingGuard, {
          rawRefs: [teachingRef, cold.teachingExecutionRef],
          pilotAllows: !hasStoredPilotScope(cold),
          surface: flow === 'canvas' ? 'canvas' : 'other',
        })
      }
      const coldResponse = await ctx.db.get(cold.submissionId)
      const coldResponseRequired = hasStoredPilotScope(cold) || cold.phase === 'reconciliation_required' || !cold.authoritativeAttemptId
      if (coldResponse
        ? coldResponse.userId !== userId || coldResponse.scopeKind !== 'v2'
          || !('assessmentOpportunityId' in coldResponse) || coldResponse.assessmentOpportunityId !== cold._id
          || coldResponse.deliveryGrantId !== cold.deliveryGrantId
          || coldResponse.evidenceStatus !== 'available' || coldResponse.invalidatedAt !== undefined
        : coldResponseRequired) return deny('evidence_unavailable')
      if (coldResponse) {
        if (!teachingGuard) {
          if (!isLegacyTeachingAllowed([coldResponse.teachingExecutionRef])) return deny('pins_mismatch')
        } else {
          requireTreatmentTeachingRef(teachingGuard, {
            rawRefs: [teachingRef, coldResponse.teachingExecutionRef],
            pilotAllows: !hasStoredPilotScope(coldResponse),
            surface: flow === 'canvas' ? 'canvas' : 'other',
          })
        }
      }
      const coldGrant = await ctx.db.get(cold.deliveryGrantId)
      if (!coldGrant || coldGrant.userId !== userId || coldGrant.assessmentOpportunityId !== cold._id
        || !['granted', 'acknowledged'].includes(coldGrant.status)) return deny('disclosure_unknown')
      if (!teachingGuard) {
        if (!isLegacyTeachingAllowed([coldGrant.teachingExecutionRef])) return deny('pins_mismatch')
      } else {
        requireTreatmentTeachingRef(teachingGuard, {
          rawRefs: [teachingRef, coldGrant.teachingExecutionRef],
          pilotAllows: !hasStoredPilotScope(coldGrant),
          surface: flow === 'canvas' ? 'canvas' : 'other',
        })
      }
      const openCheck = await relevantOpenLearnCheck(ctx, userId, cold, row._id, true)
      if (openCheck !== 'no') return deny(openCheck === 'yes' ? 'test_open' : 'disclosure_unknown')
      if (hasStoredPilotScope(cold)) {
        const coldSeparation = await pilotCheckSeparationStatus(ctx, userId, cold)
        if (coldSeparation === 'incomplete') return deny(SEPARATION_VERIFICATION_INCOMPLETE)
        if (coldSeparation === 'unavailable') return deny('evidence_unavailable')
      } else if (cold.phase === 'reconciliation_required') {
        const blocks = await ctx.db.query('sessionContentBlocks').withIndex('by_userId_and_sessionContentId_and_order', q =>
          q.eq('userId', userId).eq('sessionContentId', contentId)).take(17)
        const applications = blocks.filter(block => block.kind === 'independent_application')
        const lineages = applications.length === 1
          ? await ctx.db.query('learnArtifactLineages').withIndex('by_artifact_kind_and_artifact_id_and_nextId', q =>
            q.eq('artifact.kind', 'session_block').eq('artifact.id', applications[0]!._id).eq('nextId', undefined)).take(2)
          : []
        const lineage = lineages.length === 1 ? lineages[0]! : null
        const bound = lineage && lineage.userId === userId && lineage.evidenceStatus === 'available' && lineage.invalidatedAt === undefined
          ? await resolveArtifactLineageForOwner(ctx, userId, { reference: {
            artifact: { kind: 'session_block', id: applications[0]!._id }, key: lineage.key, revision: lineage.revision, payloadDigest: lineage.payloadDigest } },
          cold.workPlanPinId && cold.contextPins.kind === 'session'
            && cold.contextPins.studyPlanRevisionId === row.contextPins.studyPlanRevisionId ? contentId : undefined)
          : null
        if (blocks.length > 16 || applications.length !== 1 || !bound || bound.status !== 'bound'
          || bound.classification !== 'teaching' || !bound.instructionalRegistered) return deny('disclosure_unknown')
      }
    }
  }
  if (teachingGuard && row.deliveryGrantId) {
    const grant = await ctx.db.get(row.deliveryGrantId)
    if (grant && (!sameStoredTeachingRef(teachingRef, grant.teachingExecutionRef) || hasStoredPilotScope(grant))) {
      throw new LearnTeachingUnavailableError()
    }
  }
  if (teachingGuard && row.submissionId) {
    const submission = await ctx.db.get(row.submissionId)
    if (submission && (!sameStoredTeachingRef(teachingRef, submission.teachingExecutionRef) || hasStoredPilotScope(submission))) {
      throw new LearnTeachingUnavailableError()
    }
  }
  const context = await resolveAssessmentDisclosureContextForOwner(ctx, userId, id, false, teachingGuard)
  if (!context?.owned || !context.accessAvailable) return deny('unavailable')
  if (!context.evidenceAvailable) return deny('evidence_unavailable')
  if (!context.pinsMatch) return deny('pins_mismatch')
  if (hasStoredPilotScope(row) && row.reasonCode === 'novel_item_unavailable') return deny(row.reasonCode)
  if (['invalid', 'cancelled', 'abandoned', 'preparing'].includes(row.phase)) return deny('assessment_unavailable')
  if (!row.submissionId && (Date.now() < row.openAt || Date.now() >= row.closeAt)) return deny('outside_window')
  if (!row.submissionId && row.operationalEligibility !== 'eligible') return deny('assessment_unavailable')
  if (pins.data.kind !== 'measurement' && !row.submissionId) {
    try { await readLearnAssessmentScoringInput(ctx, userId, row, 'publication', 'x', teachingGuard) }
    catch (error) {
      if (error instanceof MeasurementItemBoundsError) return deny(error.code)
      if (error instanceof LearnScoringInputError) return deny('assessment_unavailable')
      throw error
    }
  }
  if (row.deliveryGrantId) {
    const grant = await ctx.db.get(row.deliveryGrantId)
    if (!teachingGuard) {
      if (grant && !isLegacyTeachingAllowed([grant.teachingExecutionRef])) return deny('pins_mismatch')
    } else if (grant) {
      requireTreatmentTeachingRef(teachingGuard, {
        rawRefs: [teachingRef, grant.teachingExecutionRef],
        pilotAllows: !hasStoredPilotScope(grant),
        surface: flow === 'canvas' ? 'canvas' : 'other',
      })
    }
    const promptDigest = pins.data.kind === 'measurement' ? pins.data.itemPins.promptDigest : pins.data.promptDigest
    if (!context.grant || grant?.provenanceVersion !== provenance(flow) || grant.projectionDigest !== promptDigest) return deny('disclosure_unknown')
  }
  let studyCase: Doc<'learnAssessmentCases'> | null = null
  if (isLearnAssessmentTestOnly(purpose.data)) {
    let catalog: Doc<'learnAssessmentCatalogs'>
    try { catalog = await requireMeasurementCapability(ctx, userId) }
    catch (error) {
      if (!(error instanceof MeasurementValidationError) && !(error instanceof MeasurementItemBoundsError) && !(error instanceof ZodError)) throw error
      return deny('unknown_history')
    }
    const caseId = pins.data.kind === 'measurement' ? pins.data.itemPins.caseId : pins.data.caseId
    studyCase = await ctx.db.get(caseId)
    if (!studyCase || studyCase.userId !== userId || !studyCase.identityValidationId)
      return deny(hasStoredPilotScope(row) ? 'evidence_unavailable' : 'novel_item_unavailable')
    if (!hasStoredPilotScope(row) && await measurementCaseExposed(ctx, userId, caseId, row._id)) return deny('novel_item_unavailable')
    const isPhaseEDelayedCheckOpportunity = pins.data.kind === 'session_application'
      && !hasStoredPilotScope(row)
      && (
        row.eligibilityPolicyVersion === PHASE_E_DELAYED_CHECK_ELIGIBILITY_POLICY_VERSION
        || (purpose.data.kind === 'retained_transfer'
          && purpose.data.clock.protocolVersion === PHASE_E_DELAYED_CHECK_PROTOCOL_VERSION)
      )
    if (isPhaseEDelayedCheckOpportunity) {
      if (
        studyCase.pilotSpaceId !== undefined
        || studyCase.usageClass !== 'instructional'
        || studyCase.reservedAt !== undefined
      ) {
        return deny('novel_item_unavailable')
      }
      const validation = await ctx.db.get(studyCase.identityValidationId)
      if (
        !validation
        || validation.userId !== userId
        || validation.evidenceStatus !== 'available'
        || validation.invalidatedAt !== undefined
        || validation.subject.kind !== 'case'
        || validation.subject.caseId !== studyCase._id
        || validation.check !== 'same_case_novelty'
        || validation.decision !== 'pass'
        || !validation.coverageWatermark
        || validation.comparedCatalogRevision !== catalog.catalogRevision
        || validation.coverageWatermark !== catalog.historyCoverageWatermark
      ) {
        return deny('novel_item_unavailable')
      }
      const bindingCheck = await verifyInstructionalNoveltyBinding(ctx, userId, catalog, studyCase, validation, {
        learningVoidId: row.learningVoidId,
        blueprintRevisionId: row.blueprintRevisionId,
        blueprintRecordRevision: row.blueprintRecordRevision,
        objectiveId: row.objectiveId,
        assessmentContractVersion: row.assessmentContractVersion,
        assessmentContractDigest: row.assessmentContractDigest,
        depth: row.depth,
      })
      if (!bindingCheck.ok) {
        return deny('novel_item_unavailable')
      }
    }
  }
  if (pins.data.kind === 'measurement') {
    const protocol = getFrozenLearnMeasurementProtocol()
    if (!protocol) return deny('protocol_not_frozen')
    if (!LEARN_MEASUREMENT_CAPABILITIES.enrollment) return deny('disabled')
    if (!assignment || assignment.userId !== userId || assignment.status !== 'admitted'
      || assignment.protocolVersion !== protocol.version || assignment.epoch !== protocol.epoch
      || !await matchesLearnMeasurementWindowPolicy(protocol, assignment.windowPolicyDigest)
      || !protocol.flows.includes(assignment.flow)) return deny('not_admitted')
    if (!row.submissionId) try {
      const manifest = await getValidatedMeasurementFamily(ctx, userId, pins.data.itemPins.familyId)
      const itemPins = pins.data.itemPins
      const caseRow = studyCase ?? await ctx.db.get(itemPins.caseId)
      if (!manifest.members.some(member => (itemPins.noveltyPolicyVersion === member.pins.noveltyPolicyVersion
        || itemPins.noveltyPolicyVersion === caseRow?.identityPolicyVersion)
        && measurementCanonical({ ...member.pins, noveltyPolicyVersion: itemPins.noveltyPolicyVersion }) === measurementCanonical(itemPins))) return deny('pins_mismatch')
    } catch (error) {
      if (!(error instanceof MeasurementValidationError) && !(error instanceof MeasurementItemBoundsError) && !(error instanceof ZodError)) throw error
      return deny(error instanceof MeasurementItemBoundsError ? error.code : 'evidence_unavailable')
    }
  }
  let phaseEMasteryLadderActive = false
  if (HAS_PHASE_E_CAPABILITIES && LEARN_PHASE_E_CAPABILITIES.masteryLadder && !row.submissionId) {
    const phaseEGate = await evaluatePhaseEMasteryLadderDeliveryGate(ctx, userId, row, Date.now(), 'grant')
    if (phaseEGate.active) {
      phaseEMasteryLadderActive = true
      if (!phaseEGate.allowed) return deny(phaseEGate.reasonCode)
    }
  }
  if (purpose.data.kind === 'retained_transfer' && !row.submissionId) {
    const basis = await ctx.db.get(purpose.data.basisAttemptId)
    if (basis) {
      if (!teachingGuard) {
        if (!isLegacyTeachingAllowed([basis.teachingExecutionRef])) return deny('pins_mismatch')
      } else {
        requireTreatmentTeachingRef(teachingGuard, {
          rawRefs: [teachingRef, basis.teachingExecutionRef],
          pilotAllows: !hasStoredPilotScope(basis),
          surface: flow === 'canvas' ? 'canvas' : 'other',
        })
      }
    }
    if (!basis || basis.userId !== userId || basis.objectiveId !== row.objectiveId || basis.blueprintRevisionId !== row.blueprintRevisionId) {
      return deny('retained_promotion_ineligible')
    }
    if (!phaseEMasteryLadderActive) {
      const { record } = await getScopedMasteryRecord(ctx, userId, row.blueprintRevisionId, row.objectiveId)
      if (!isLearnRetainedPromotionTimeEligible({ previousState: record?.state ?? 'unseen', acceptedAt: Date.now(),
        firstIndependentLocalDate: record?.firstIndependentLocalDate ?? null, firstIndependentTimezone: record?.firstIndependentTimezone ?? null })) return deny('retained_promotion_ineligible')
    }
  }
  return { row, context, assignment, studyCase, reasonCode: null, teachingRef }
}

async function assessmentProjection(ctx: ReadCtx, userId: string, row: Doc<'learnAssessmentOpportunities'>) {
  const pins = row.assessmentPins
  if (pins.kind === 'measurement') {
    const item = await ctx.db.get(pins.itemPins.itemId)
    if (!item?.prompt || item.userId !== userId || !await measurementPromptMatches(item, pins.itemPins.promptDigest)) return null
    let deliveredOptions: LearnDeliveredOption[] | undefined
    if (item.deliveredOptions !== undefined) {
      if (item.responseSpec.kind !== 'keyed') return null
      const parsedOptions = learnDeliveredOptionsSchema.safeParse(item.deliveredOptions)
      if (!parsedOptions.success
        || !hasServerIssuedDeliveredOptionIds(parsedOptions.data)
        || parsedOptions.data.length < Math.max(LEARN_DELIVERED_OPTIONS_MIN, item.responseSpec.maxSelections)) {
        return null
      }
      const [objective, spec] = await Promise.all([
        ctx.db.get(row.objectiveId),
        ctx.db.get(pins.itemPins.scoringSpecId),
      ])
      if (!objective || objective.userId !== userId || !spec || spec.userId !== userId
        || spec.itemId !== item._id || spec.digest !== item.scoringSpecDigest
        || spec.payload?.kind !== 'keyed'
        || !spec.referenceSolution || !spec.derivation) {
        return null
      }
      const optionIds = new Set(parsedOptions.data.map(option => option.optionId))
      if (spec.payload.acceptedSets.some(set => set.some(key => !optionIds.has(key)))) {
        return null
      }
      if (detectMeasurementDeliveredOptionsLeak({
        prompt: item.prompt,
        declaredStimulus: item.declaredStimulus ?? null,
        deliveredOptions: parsedOptions.data,
        rubrics: [objective.assessmentContract],
        privateScoring: spec.payload,
        referenceSolution: spec.referenceSolution,
        derivation: spec.derivation,
      }).leaked) {
        return null
      }
      deliveredOptions = parsedOptions.data.map(({ optionId, text }) => ({ optionId, text }))
    }
    return { identity: { kind: 'measurement' as const, itemId: item._id, itemRevision: item.revision, promptDigest: item.promptDigest },
      prompt: item.prompt, declaredStimulus: item.declaredStimulus ?? null, instructions: 'Respond using the declared test material.',
      responseSpec: item.responseSpec, ...(deliveredOptions ? { deliveredOptions } : {}), projectionDigest: item.promptDigest }
  }
  const objective = await ctx.db.get(row.objectiveId)
  if (!objective?.assessmentContract || typeof objective.assessmentContract === 'string'
    || await privacyDigest(objective.assessmentContract) !== row.assessmentContractDigest) return null
  const responseSpec = { kind: 'bounded_rubric' as const, version: 'learn-v2.text-response.v1', maxCodeUnits: 12000 as const }
  if (pins.kind === 'calibration') {
    if (await privacyDigest(objective.assessmentContract.instructions) !== pins.promptDigest) return null
    return { identity: { kind: 'calibration' as const, objectiveId: row.objectiveId, blueprintRevisionId: row.blueprintRevisionId, promptDigest: pins.promptDigest },
      prompt: objective.assessmentContract.instructions, declaredStimulus: null, instructions: 'Respond to the check.', responseSpec, projectionDigest: pins.promptDigest }
  }
  if (row.contextPins.kind !== 'session') return null
  const content = await ctx.db.get(row.contextPins.sessionContentId)
  const sources = content && await readLearnV2ContentEvidenceSources(ctx, userId, content, row.learningVoidId)
  if (!content || !sources) return null
  let rubric: unknown
  try { rubric = JSON.parse(content.assessmentRubricSnapshot ?? '') } catch (error) {
    if (!(error instanceof SyntaxError)) throw error
    return null
  }
  if (await privacyDigest(rubric) !== pins.rubricDigest) return null
  const blocks = await ctx.db.query('sessionContentBlocks').withIndex('by_userId_and_sessionContentId_and_order', q => q.eq('userId', userId).eq('sessionContentId', content._id)).take(17)
  const prompts = blocks.filter(block => (block.kind === 'independent_application' || block.kind === 'transfer_challenge') && block.content)
  if (blocks.length > 16 || prompts.length !== 1 || await privacyDigest(prompts[0]!.content) !== pins.promptDigest) return null
  if (detectPrivateRubricEcho({
    rubrics: [rubric, objective.assessmentContract],
    texts: [{ label: `assessment:${prompts[0]!.kind}`, text: prompts[0]!.content! }],
  }).leaked) {
    return null
  }
  return { identity: { kind: 'session_application' as const, sessionContentId: content._id, contentRevision: content.revision, promptDigest: pins.promptDigest },
    prompt: prompts[0]!.content!, declaredStimulus: null, instructions: 'Respond to the check.', responseSpec, projectionDigest: pins.promptDigest,
    sourceSnapshotIds: [...sources] }
}

async function assessmentGrantReason(ctx: ReadCtx, userId: string, row: Doc<'learnAssessmentOpportunities'>, expectedRevision: number, studyCase: Doc<'learnAssessmentCases'> | null) {
  if (row.phase !== 'ready' || row.submissionId) return 'assessment_unavailable'
  if (row.revision !== expectedRevision) return 'revision_conflict'
  if (row.assessmentPins.kind === 'measurement') {
    const pins = learnMeasurementItemPinsSchema.parse(row.assessmentPins.itemPins)
    if (await usesTodayAdmission(ctx, row)) return null
    return await measurementItemReason(ctx, userId, pins, row, row.scoringBinding)
      ?? (await readPilotCheckDisposition(ctx, row, studyCase))?.reasonCode ?? null
  }
  return null
}

export async function readLearnAssessmentGrantReason(ctx: ReadCtx, userId: string, id: Id<'learnAssessmentOpportunities'>, flow: Flow, expectedRevision: number) {
  ctx = measurementReadContext(ctx, userId)
  const authority = await deliveryAuthority(ctx, userId, id, flow)
  if (authority.reasonCode !== null) return authority.reasonCode
  if (!await assessmentProjection(ctx, userId, authority.row)) return 'evidence_unavailable'
  return await assessmentGrantReason(ctx, userId, authority.row, expectedRevision, authority.studyCase)
}

export async function grantLearnAssessmentDeliveryForOwner(
  ctx: MutationCtx,
  userId: string,
  request: { assessmentOpportunityId: Id<'learnAssessmentOpportunities'>; expectedRevision: number; idempotencyKey: string; flow: 'today' | 'canvas' },
  onOpenAdmission?: () => void,
  onPilotTarget?: (row: Doc<'learnAssessmentOpportunities'>) => void,
  teachingGuard?: AnyTeachingTxGuard,
): Promise<LearnV2DeliveryGrant> {
  ctx = measurementReadContext(ctx, userId)
  const { flow, ...input } = request
  parsePublicLearnRequest(grantAssessmentDeliverySchema, { version: LEARN_V2_PUBLIC_API_VERSION, ...input })
  const authority = await deliveryAuthority(ctx, userId, request.assessmentOpportunityId, flow, onOpenAdmission, false, onPilotTarget, teachingGuard)
  if ('separationLost' in authority && authority.separationLost?.status === 'admitted') {
    await closePilotCheckForSeparation(ctx, authority.separationLost, authority.row)
  } else if (authority.reasonCode === 'disabled' || authority.reasonCode === 'not_admitted' || authority.reasonCode === 'protocol_not_frozen') {
    await recordPilotDeliveryInterruption(ctx, authority.row)
  } else if (authority.row.revision === request.expectedRevision && (authority.reasonCode === 'evidence_unavailable' || authority.reasonCode === 'pins_mismatch')) {
    await recordPilotDeliveryDenial(ctx, authority.row)
  }
  if (authority.reasonCode !== null) return authority.reasonCode === 'disabled' ? disabledLearnV2Result() : unavailable(authority.reasonCode)
  const { row } = authority
  const teachingRef = 'teachingRef' in authority ? authority.teachingRef : undefined
  const key = `assessment-delivery:${await privacyDigest(request.idempotencyKey)}`
  const fingerprint = await privacyDigest({ command, ...input, flow })
  const prior = await ctx.db.query('learnPlanCommandReceipts').withIndex('by_userId_and_idempotencyKey', q => q.eq('userId', userId).eq('idempotencyKey', key)).unique()
  if (prior) {
    if (!teachingGuard) {
      if (!isLegacyTeachingAllowed([prior.teachingExecutionRef])) return unavailable('assessment_unavailable')
    } else {
      requireTreatmentTeachingRef(teachingGuard, {
        rawRefs: [teachingRef, row.teachingExecutionRef, prior.teachingExecutionRef],
        pilotAllows: !hasStoredPilotScope(row) && !hasStoredPilotScope(prior),
        surface: flow === 'canvas' ? 'canvas' : 'other',
      })
    }
    if (prior.command !== command || prior.requestFingerprint !== fingerprint) return unavailable('idempotency_conflict')
  }
  if (row.deliveryGrantId) {
    const existingGrant = await ctx.db.get(row.deliveryGrantId)
    if (existingGrant) {
      if (!teachingGuard) {
        if (!isLegacyTeachingAllowed([existingGrant.teachingExecutionRef])) return unavailable('assessment_unavailable')
      } else {
        requireTreatmentTeachingRef(teachingGuard, {
          rawRefs: [teachingRef, row.teachingExecutionRef, existingGrant.teachingExecutionRef],
          pilotAllows: !hasStoredPilotScope(row) && !hasStoredPilotScope(existingGrant),
          surface: flow === 'canvas' ? 'canvas' : 'other',
        })
      }
    }
  }
  const projection = await assessmentProjection(ctx, userId, row)
  if (!projection) {
    if (row.revision === request.expectedRevision) await recordPilotDeliveryDenial(ctx, row)
    return unavailable('evidence_unavailable')
  }
  if (prior || row.deliveryGrantId && row.phase === 'test_open') {
    if (prior) {
      const saved: unknown = JSON.parse(prior.response)
      if (!saved || typeof saved !== 'object' || !('deliveryGrantId' in saved) || saved.deliveryGrantId !== row.deliveryGrantId) return unavailable('disclosure_unknown')
    }
    if (!await recordPilotDeliveryWitness(ctx, row, { surface: flow, effectiveAt: Date.now() })) return unavailable('evidence_unavailable')
    return { version: LEARN_V2_PUBLIC_API_VERSION, status: 'granted', assessmentOpportunityId: row._id, deliveryGrantId: row.deliveryGrantId!,
      revision: prior ? request.expectedRevision + 1 : row.revision, phase: 'test_open' }
  }
  const reason = await assessmentGrantReason(ctx, userId, row, request.expectedRevision, authority.studyCase)
  if (reason) {
    if (reason === 'novel_item_unavailable' && authority.assignment?.status === 'admitted' && hasStoredPilotScope(row))
      await recordPilotCheckDenial(ctx, authority.assignment, row, 'stimulus_exposed')
    else if (reason === 'evidence_unavailable' || reason === 'pins_mismatch' || reason === 'family_quarantined')
      await recordPilotDeliveryDenial(ctx, row)
    return unavailable(reason)
  }
  await retainLearnAssessmentPlanPin(ctx, row, { sourceSnapshotIds: projection.sourceSnapshotIds })
  const pins = row.assessmentPins
  const now = Date.now()
  if (!await recordPilotDeliveryWitness(ctx, row, { surface: flow, effectiveAt: now })) return unavailable('evidence_unavailable')
  const pilotScoped = hasStoredPilotScope(row)
  const stimulusHash = pilotScoped
    ? await stimulusExposureHash(userId, authority.studyCase?.scenarioFingerprint ?? await normalizedInstructionalCaseFingerprint(projection.prompt))
    : undefined
  if (pilotScoped) ctx = await withPilotMembership(ctx, userId, row.learningVoidId)
  const caseId = pins.kind === 'measurement' ? pins.itemPins.caseId : pins.caseId
  const deliveryGrantId = await ctx.db.insert('learnAssessmentExposures', {
    userId, storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION, createdAt: now, serverTime: now,
    learningVoidId: row.learningVoidId, blueprintRevisionId: row.blueprintRevisionId, objectiveId: row.objectiveId,
    assessmentOpportunityId: row._id, ...(row.assignmentId ? { assignmentId: row.assignmentId } : {}),
    ...(row.contextPins.kind === 'session' ? { studySessionId: row.contextPins.studySessionId,
      ...(row.contextPins.canvas ? { threadId: row.contextPins.canvas.threadId, activityId: row.contextPins.canvas.activityId } : {}) } : {}),
    ...(pins.kind === 'measurement' ? { caseId: pins.itemPins.caseId, itemId: pins.itemPins.itemId, itemRevision: pins.itemPins.itemRevision,
      familyId: pins.itemPins.familyId, formLabel: pins.itemPins.formLabel, projectionDigest: pins.itemPins.promptDigest }
      : { caseId: pins.caseId, projectionDigest: pins.promptDigest }),
    purpose: row.purpose.kind === 'measurement_cold' ? 'cold_measurement' : row.purpose.kind === 'measurement_delayed' ? 'delayed_measurement'
      : row.purpose.kind === 'retained_transfer' ? 'retained_check' : row.purpose.kind === 'calibration' ? 'calibration' : 'practice',
    status: 'granted', ...(stimulusHash ? { stimulusHash } : {}), deliveryReceiptHash: await privacyDigest([command, row._id]),
    policyVersion: LEARN_V2_ASSESSMENT_DISCLOSURE_VERSION, provenanceVersion: provenance(flow),
    ...(teachingRef ? { teachingExecutionRef: teachingRef } : {}),
  })
  await ctx.db.patch(row._id, { deliveryGrantId, phase: 'test_open', revision: row.revision + 1,
    deliveryPins: row.deliveryPins ?? { version: LEARN_V2_RESPONSE_DELIVERY_PINS_VERSION, confidenceRequested: false } })
  if (await usesTodayAdmission(ctx, row)) {
    if (!await transitionTodayAdmission(ctx, userId, { kind: 'grant', id: row._id, grantId: deliveryGrantId }))
      throw new Error('Learn Today grant authority changed')
  }
  if (pins.kind === 'measurement') await invalidateTodayAuthority(ctx, userId, [pins.itemPins.caseId], now, row._id)
  const assignment = authority.assignment ?? (row.assignmentId ? await ctx.db.get(row.assignmentId) : null)
  if (assignment?.status === 'admitted')
    await writeMeasurementOpportunityFact(ctx, assignment, (await ctx.db.get(row._id))!)
  const result = { version: LEARN_V2_PUBLIC_API_VERSION, status: 'granted' as const, assessmentOpportunityId: row._id,
    deliveryGrantId, revision: row.revision + 1, phase: 'test_open' as const }
  await ctx.db.insert('learnPlanCommandReceipts', { userId, learningVoidId: row.learningVoidId, idempotencyKey: key,
    command, requestFingerprint: fingerprint, response: JSON.stringify(result), createdAt: now,
    ...(teachingRef ? { teachingExecutionRef: teachingRef } : {}) })
  if (stimulusHash) await retainPilotStimulusExposure(ctx, userId, caseId, stimulusHash)
  return result
}

export async function readLearnAssessmentForOwner(ctx: ReadCtx, userId: string, id: Id<'learnAssessmentOpportunities'>, flow: Flow,
  onOpenAdmission?: () => void, onPilotTarget?: (row: Doc<'learnAssessmentOpportunities'>) => void,
  teachingGuard?: AnyTeachingTxGuard): Promise<LearnV2AssessmentDelivery> {
  ctx = measurementReadContext(ctx, userId)
  const authority = await deliveryAuthority(ctx, userId, id, flow, onOpenAdmission, false, onPilotTarget, teachingGuard)
  if (authority.reasonCode) return authority.reasonCode === 'disabled' ? disabledLearnV2Result() : unavailable(authority.reasonCode)
  if (authority.row.deliveryGrantId && hasStoredPilotScope(authority.row) && authority.row.assessmentPins.kind === 'measurement' && !hasPilotDeliveryWitness(authority.row, flow)) return unavailable('evidence_unavailable')
  const projection = await assessmentProjection(ctx, userId, authority.row)
  if (!projection || !authority.context) return unavailable('evidence_unavailable')
  return projectDeliveredAssessment(projection, authority.context)
}

export async function readLearnAssessmentStateForOwner(ctx: ReadCtx, userId: string, id: Id<'learnAssessmentOpportunities'>, flow: Flow,
  option?: true | (() => void), onPilotTarget?: (row: Doc<'learnAssessmentOpportunities'>) => void,
  teachingGuard?: AnyTeachingTxGuard): Promise<LearnV2AssessmentState> {
  ctx = measurementReadContext(ctx, userId)
  const authority = await deliveryAuthority(ctx, userId, id, flow, typeof option === 'function' ? option : undefined, option === true, onPilotTarget, teachingGuard)
  if (authority.reasonCode) return authority.reasonCode === 'disabled' ? disabledLearnV2Result() : unavailable(authority.reasonCode)
  if (!authority.context) return unavailable('disclosure_unknown')
  const { row, context, studyCase } = authority
  const disposition = await readPilotCheckDisposition(ctx, row, studyCase)
  if (disposition) return unavailable(disposition.reasonCode)
  return { version: LEARN_V2_PUBLIC_API_VERSION, status: 'available', assessmentOpportunityId: row._id, revision: row.revision,
    phase: row.phase, submissionId: row.submissionId ?? null, capabilities: resolveLearnAssessmentCapabilities({ lifecycle: context.lifecycle,
      enabled: true, authorized: true, evidenceAvailable: context.evidenceAvailable, pinsMatch: context.pinsMatch,
      validScore: row.authoritativeAttemptId !== undefined && ['scored_pass', 'scored_fail'].includes(row.phase) }) }
}
