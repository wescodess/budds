import { getLearnSession } from './learnV2SessionStates'
import { getLiveFolder } from './folderAncestry'
import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import {
  LEARN_DELIVERED_OPTIONS_MIN, learnDeliveredOptionsSchema, measurementPromptDigestPayload,
  type LearnMeasurementItemPins,
} from '../../shared/learn-v2-measurement'
import type { AdaptiveAssessmentReference } from '../../shared/learn-adaptive-activity-plan'
import { validateAdaptiveProviderPayload } from '../../shared/adaptive-v2-pilot-policy'
import { LEARN_MEASUREMENT_ITEM_LIMITS as itemLimits } from '../../shared/learn-v2-measurement-item-limits'
import { LEARN_MEASUREMENT_CAPABILITIES, LEARN_MEASUREMENT_STORAGE_LIMITS as storageLimits } from '../../shared/learn-v2-measurement-storage-manifest'
import { isEqualGroupsRenderer } from './learnV2EqualGroupsPack'
import { hasStoredPilotScope, isRetiringPilot, readPilotSpace } from './learnV2PilotBoundary'
import { measurementSupportPins, readMeasurementClaims, readMeasurementSupports } from './learnV2MeasurementEvidenceReads'
import { measurementFamilyDeliveryReason, requiresKeyedFamilyEvidence } from './learnV2MeasurementItems'
import { measurementReadContext } from './learnV2MeasurementReadContext'
import { privacyDigest, sourceBodyAvailable } from './learnV2ResponsePrivacy'
import { hasLearnCarriedSessionAuthority, hasLearnReflowPlanAuthority, hasLearnSessionReflowAuthority } from './learnV2FixedChecks'
import { readLearnAssessmentPlanPin } from './learnV2PlanPins'
import { documentMatchesSnapshot } from './learnV2BackingSource'
import { isDownstreamPublicSourceWithdrawn } from './learnPhaseGDownstreamAuthority'
import { hasTodayReadRoom, readLearnAuthorityRows, readTodayPreparationRows, requireLearnAuthorityReadRoom, throwLearnReadBudgetExceeded } from './learnV2AuthorityReads'
import type { MeasurementScope } from './learnV2Measurement'
import { isLegacyTeachingAllowed } from './learnV2TeachingLegacyGuard'
import { requireTreatmentTeachingRef } from './learnV2TeachingErrors'
import type { StoredLearnTeachingExecutionRef } from './learnV2TeachingExecution'
import type { AnyTeachingTxGuard } from './learnV2TeachingSlice5Guards'

type ReadCtx = QueryCtx | MutationCtx

export async function measurementScopeReason(
  ctx: ReadCtx,
  userId: string,
  scope: MeasurementScope & { teachingExecutionRef?: StoredLearnTeachingExecutionRef },
  dependencies?: Set<string>,
  storedTodayAdmission = false,
  teachingGuard?: AnyTeachingTxGuard,
) {
  if (dependencies && !await hasTodayReadRoom(ctx, 8)) throwLearnReadBudgetExceeded()
  const [learningVoid, blueprint, objective] = await Promise.all([
    ctx.db.get(scope.learningVoidId), ctx.db.get(scope.blueprintRevisionId), ctx.db.get(scope.objectiveId),
  ])
  const folder = learningVoid && await getLiveFolder(ctx, userId, learningVoid.folderId)
  if (!learningVoid || !blueprint || !objective || !folder
    || [learningVoid, blueprint, objective, folder].some(row => row.userId !== userId)
    || learningVoid.status === 'archived'
    || (!teachingGuard && !isLegacyTeachingAllowed([learningVoid.teachingExecutionRef, blueprint.teachingExecutionRef]))
    || hasStoredPilotScope(learningVoid) && await isRetiringPilot(ctx, { learningVoidId: scope.learningVoidId }, userId)
    || blueprint.learningVoidId !== learningVoid._id
    || objective.blueprintRevisionId !== blueprint._id) return 'pins_mismatch'
  if (teachingGuard) {
    requireTreatmentTeachingRef(teachingGuard, {
      rawRefs: [learningVoid.teachingExecutionRef, blueprint.teachingExecutionRef, scope.teachingExecutionRef],
      pilotAllows: !hasStoredPilotScope(learningVoid) && !hasStoredPilotScope(blueprint) && !hasStoredPilotScope(folder),
    })
  }
  if (learningVoid.activeBlueprintRevisionId !== blueprint._id || !['accepted', 'active'].includes(blueprint.status)
    || blueprint.acceptedAt === undefined || blueprint.recordRevision !== scope.blueprintRecordRevision
    || objective.depth !== scope.depth || !objective.assessmentContract || typeof objective.assessmentContract === 'string'
    || objective.assessmentContract.version !== scope.assessmentContractVersion
    || await privacyDigest(objective.assessmentContract) !== scope.assessmentContractDigest) return 'pins_mismatch'
  const pins = scope.contextPins
  if (pins.kind === 'calibration') return 'pins_mismatch'
  const [plan, revision] = await Promise.all([ctx.db.get(pins.studyPlanId), ctx.db.get(pins.studyPlanRevisionId)])
  const hasWorkPin = scope.workPlanPinId !== undefined
  const carriedSession = !hasWorkPin && pins.kind === 'session' && (scope.purpose?.kind === 'independent_application' || scope.purpose?.kind === 'retained_transfer')
    ? await getLearnSession(ctx, pins.studySessionId) : null
  const frozenPlan = revision && (hasWorkPin ? scope._id && scope.userId === userId
    && await readLearnAssessmentPlanPin(ctx, { ...scope, _id: scope._id, userId }, revision, true)
    : (scope.purpose?.kind === 'measurement_cold' || scope.purpose?.kind === 'measurement_delayed')
    && await hasLearnReflowPlanAuthority(ctx, userId, revision, pins.planRecordRevision, dependencies, storedTodayAdmission)
    || carriedSession && await hasLearnCarriedSessionAuthority(ctx, userId, carriedSession, revision, pins.planRecordRevision))
  if (!plan || !revision || plan.userId !== userId || revision.userId !== userId
    || (!teachingGuard && !isLegacyTeachingAllowed([plan.teachingExecutionRef, revision.teachingExecutionRef]))
    || plan.learningVoidId !== learningVoid._id || revision.learningVoidId !== learningVoid._id
    || revision.studyPlanId !== plan._id || !frozenPlan && (hasWorkPin || plan.activeRevisionId !== revision._id
      || !['accepted', 'active'].includes(revision.status) || revision.recordRevision !== pins.planRecordRevision) || revision.acceptedAt === undefined
    || revision.blueprintRevisionId !== blueprint._id || revision.blueprintRecordRevision !== blueprint.recordRevision
    || revision.revision !== pins.planRevision) return 'pins_mismatch'
  if (teachingGuard) {
    requireTreatmentTeachingRef(teachingGuard, {
      rawRefs: [learningVoid.teachingExecutionRef, blueprint.teachingExecutionRef, plan.teachingExecutionRef, revision.teachingExecutionRef, scope.teachingExecutionRef],
      pilotAllows: !hasStoredPilotScope(plan) && !hasStoredPilotScope(revision),
    })
  }
  if (hasWorkPin && !scope.submissionId && plan.activeRevisionId !== revision._id
    && scope.purpose?.kind === 'independent_application' && pins.kind === 'session') {
    const session = await getLearnSession(ctx, pins.studySessionId)
    if (!session || !await hasLearnSessionReflowAuthority(ctx, userId, session, revision, pins.planRecordRevision)) return 'pins_mismatch'
  }
  if (dependencies) for (const row of [learningVoid, blueprint, objective, folder, plan, revision]) dependencies.add(row._id)
  return null
}

export async function measurementPromptMatches(item: Doc<'learnMeasurementItems'>, promptDigest: string) {
  if (!item.prompt?.trim()) return false
  if (item.deliveredOptions !== undefined) {
    if (item.responseSpec.kind !== 'keyed') return false
    const parsedOptions = learnDeliveredOptionsSchema.safeParse(item.deliveredOptions)
    if (!parsedOptions.success
      || parsedOptions.data.length < Math.max(LEARN_DELIVERED_OPTIONS_MIN, item.responseSpec.maxSelections)) {
      return false
    }
  }
  return await privacyDigest(measurementPromptDigestPayload({
    prompt: item.prompt,
    declaredStimulus: item.declaredStimulus ?? null,
    responseSpec: item.responseSpec,
    ...(item.deliveredOptions === undefined ? {} : { deliveredOptions: item.deliveredOptions }),
  })) === promptDigest
}

export function measurementDeliveryProviderAvailable(binding: Doc<'learnAssessmentOpportunities'>['scoringBinding']) {
  return binding.kind !== 'model' || Boolean(process.env.OPENROUTER_API_KEY?.trim() && process.env.CF_ACCOUNT_ID?.trim()
    && process.env.CLOUDFLARE_AI_GATEWAY_ID?.trim())
}

function matchesMeasurementCapabilityScope(
  row: Pick<
    Doc<'learnMeasurementItems'>,
    'learningVoidId' | 'blueprintRevisionId' | 'objectiveId' | 'blueprintRecordRevision' | 'assessmentContractVersion' | 'assessmentContractDigest' | 'depth'
  >,
  scope: MeasurementScope,
): boolean {
  return row.learningVoidId === scope.learningVoidId
    && row.blueprintRevisionId === scope.blueprintRevisionId
    && row.objectiveId === scope.objectiveId
    && row.blueprintRecordRevision === scope.blueprintRecordRevision
    && row.assessmentContractVersion === scope.assessmentContractVersion
    && row.assessmentContractDigest === scope.assessmentContractDigest
    && row.depth === scope.depth
}

export async function measurementItemReason(ctx: ReadCtx, userId: string, pins: LearnMeasurementItemPins, scope: MeasurementScope,
  scoringBinding: Doc<'learnAssessmentOpportunities'>['scoringBinding'], options: {
    dependencies?: Set<string>, checkContents?: boolean, canvasReference?: AdaptiveAssessmentReference, checkDeliverySettings?: boolean,
    availableSince?: number, sourceSnapshotIds?: Set<Id<'learnSourceSnapshots'>>, requireCanvasPayload?: boolean,
  } | boolean = {}) {
  const { dependencies, checkContents = false, canvasReference, checkDeliverySettings = true, availableSince, sourceSnapshotIds, requireCanvasPayload = false } =
    typeof options === 'boolean' ? { requireCanvasPayload: options } : options
  ctx = measurementReadContext(ctx, userId)
  if (checkContents) await requireLearnAuthorityReadRoom(ctx, 5)
  if (dependencies && !await hasTodayReadRoom(ctx, 5)) throwLearnReadBudgetExceeded()
  const [item, family, spec, caseRow, validation] = await Promise.all([
    ctx.db.get(pins.itemId), ctx.db.get(pins.familyId), ctx.db.get(pins.scoringSpecId), ctx.db.get(pins.caseId), ctx.db.get(pins.publicationValidationId),
  ])
  if (!item || !family || !spec || !caseRow || !validation || [item, family, spec, caseRow, validation].some(row => row.userId !== userId)) return 'novel_item_unavailable'
  if (LEARN_MEASUREMENT_CAPABILITIES.responses && (isEqualGroupsRenderer(item.generatorVersion) || caseRow.pilotSpaceId !== undefined)) {
    const pilot = await readPilotSpace(ctx, userId, scope.learningVoidId)
    if (!isEqualGroupsRenderer(item.generatorVersion) || pilot?.objectiveId !== scope.objectiveId
      || caseRow.pilotSpaceId !== scope.learningVoidId) return 'novel_item_unavailable'
  }
  if (family.status === 'quarantined' || family.status === 'retired') return 'family_quarantined'
  if (item.status !== 'published' || caseRow.usageClass !== 'measurement_reserved' || !caseRow.identityValidationId
    || validation.decision !== 'pass' || validation.check !== 'publication' || !validation.coverageWatermark
    || validation.subject.kind !== 'item' || validation.subject.itemId !== item._id || validation.subjectRevision !== item.revision) return 'novel_item_unavailable'
  if (item.evidenceStatus !== 'available' || family.evidenceStatus !== 'available' || spec.evidenceStatus !== 'available'
    || validation.evidenceStatus !== 'available' || item.invalidatedAt !== undefined || family.invalidatedAt !== undefined
    || spec.invalidatedAt !== undefined || validation.invalidatedAt !== undefined || !spec.payload || !spec.referenceSolution || !item.prompt) return 'evidence_unavailable'
  if ([item, family, spec, validation].some(row => !matchesMeasurementCapabilityScope(row, scope))
    || item.revision !== pins.itemRevision || item.caseId !== pins.caseId
    || item.familyId !== pins.familyId || item.familyRevision !== pins.familyRevision || family.revision !== pins.familyRevision
    || item.formLabel !== pins.formLabel || item.promptDigest !== pins.promptDigest || item.scoringSpecId !== spec._id
    || spec.itemId !== item._id || spec.revision !== pins.scoringSpecRevision || item.scoringSpecRevision !== spec.revision
    || spec.digest !== pins.scoringSpecDigest || item.scoringSpecDigest !== spec.digest || item.supportManifestDigest !== pins.supportManifestDigest
    || item.publicationValidationId !== pins.publicationValidationId || family.equivalenceVersion !== pins.equivalenceVersion
    || await privacyDigest(spec.scoringBinding) !== await privacyDigest(scoringBinding) || item.responseSpec.kind !== spec.payload.kind) return 'pins_mismatch'
  if (checkContents && (!await measurementPromptMatches(item, pins.promptDigest) || await privacyDigest({ payload: spec.payload,
    referenceSolution: spec.referenceSolution, derivation: spec.derivation, scoringBinding: spec.scoringBinding }) !== pins.scoringSpecDigest)) return 'pins_mismatch'
  if (canvasReference && await privacyDigest(canvasReference.responseSpec) !== await privacyDigest(item.responseSpec)) return 'pins_mismatch'
  // Both initial admission and re-reading an open Today grant pass here.
  // Check the entire keyed family before consulting individual supports.
  if (LEARN_MEASUREMENT_CAPABILITIES.delivery && LEARN_MEASUREMENT_CAPABILITIES.responses
    && scope.purpose?.kind === 'measurement_delayed' && !scope.submissionId
    && family.pilotSpaceId === undefined && requiresKeyedFamilyEvidence(item)) {
    const reason = await measurementFamilyDeliveryReason(ctx, userId, pins, caseRow)
    if (reason) return reason
  }
  if (dependencies) for (const row of [item, family, spec, caseRow, validation]) dependencies.add(row._id)
  const claimLimit = scope.submissionId ? storageLimits.maxClaims : itemLimits.claims
  const supportLimit = scope.submissionId ? storageLimits.maxSupportsPerClaim : itemLimits.supportsPerClaim
  const claimsRange = () => ctx.db.query('learnMeasurementClaims')
    .withIndex('by_userId_and_itemId_and_order', q => q.eq('userId', userId).eq('itemId', item._id))
  const claims = checkContents ? await readLearnAuthorityRows(ctx, claimsRange(), claimLimit, 2 * itemLimits.publicationBytes)
    : dependencies ? await readTodayPreparationRows(ctx, claimsRange(), claimLimit + 1) : await readMeasurementClaims(ctx, userId, item._id, claimLimit)
  if (!claims) {
    if (checkContents) return 'item_evidence_limit'
    throwLearnReadBudgetExceeded()
  }
  if (!claims.length || claims.length > claimLimit) return 'unmeasurable_no_t0'
  if (canvasReference && (canvasReference.claims.length !== claims.length || claims.some((claim, index) => {
    const reference = canvasReference.claims[index]
    return reference?.claimId !== claim._id || reference.revision !== claim.revision || reference.claimDigest !== claim.claimDigest
  }))) return 'pins_mismatch'
  let evidenceRows = 0
  const sources = new Set<Id<'learnSourceSnapshots'>>()
  const manifest = []
  for (const claim of claims) {
    if (!matchesMeasurementCapabilityScope(claim, scope)) return 'pins_mismatch'
    if (claim.evidenceStatus !== 'available' || claim.invalidatedAt !== undefined || claim.scoringSpecId !== spec._id
      || checkContents && (!claim.claim || await privacyDigest(claim.claim) !== claim.claimDigest)) return 'evidence_unavailable'
    const supportsRange = () => ctx.db.query('learnMeasurementSupports')
      .withIndex('by_userId_and_claimId', q => q.eq('userId', userId).eq('claimId', claim._id))
    const supports = checkContents ? await readLearnAuthorityRows(ctx, supportsRange(), supportLimit, 2 * itemLimits.publicationBytes)
      : dependencies ? await readTodayPreparationRows(ctx, supportsRange(), supportLimit + 1) : await readMeasurementSupports(ctx, userId, claim._id, supportLimit)
    if (!supports) {
      if (checkContents) return 'item_evidence_limit'
      throwLearnReadBudgetExceeded()
    }
    evidenceRows += supports.length
    if (!scope.submissionId && evidenceRows > itemLimits.evidenceRows) return 'item_evidence_limit'
    if (!supports.length || supports.length > supportLimit) return 'unmeasurable_no_t0'
    if (checkContents) manifest.push({ order: claim.order, part: claim.part, claim: claim.claim, claimDigest: claim.claimDigest,
      revision: claim.revision, supports: supports.map(measurementSupportPins) })
    for (const support of supports) {
      if (checkContents) await requireLearnAuthorityReadRoom(ctx, 8)
      if (dependencies && !await hasTodayReadRoom(ctx, 8)) throwLearnReadBudgetExceeded()
      if (!matchesMeasurementCapabilityScope(support, scope)) return 'pins_mismatch'
      const [source, excerpt] = await Promise.all([ctx.db.get(support.sourceSnapshotId), ctx.db.get(support.sourceExcerptId)])
      if (!source || !excerpt || source.userId !== userId || excerpt.userId !== userId || source.learningVoidId !== scope.learningVoidId
        || source.status !== 'user_accepted' || source.effectiveStatus !== 'user_accepted'
        || source.conflictStatus !== 'clear' || source.rightsStatus === 'prohibited'
        || source.evidencePurgedAt !== undefined || excerpt.evidencePurgedAt !== undefined || support.evidenceStatus !== 'available'
        || support.invalidatedAt !== undefined || support.itemId !== item._id || support.scoringSpecId !== spec._id
        || source.revision !== support.sourceSnapshotRevision || (source.recordRevision ?? 1) !== support.sourceRecordRevision
        || source.contentHash !== support.sourceContentHash || source.sourceRevision !== support.sourceRevision
        || excerpt.sourceSnapshotId !== source._id || support.entailment !== 'entailed' || !support.verifierVersion || !support.verifierModel
        || !await sourceBodyAvailable(ctx, userId, source._id)) return 'evidence_unavailable'
      if (checkContents && (await privacyDigest(excerpt.excerpt) !== support.excerptDigest
        || await privacyDigest(excerpt.locator) !== support.locatorDigest)) return 'evidence_unavailable'
      const identity = await ctx.db.get(source.sourceIdentityId)
      if (!identity || identity.userId !== userId || identity.learningVoidId !== scope.learningVoidId
        || identity.origin === 'folder_document' && !identity.folderDocumentId
        || identity.tombstonedAt !== undefined) return 'evidence_unavailable'
      if (
        family.pilotSpaceId === undefined
        && identity.origin !== 'folder_document'
        && await isDownstreamPublicSourceWithdrawn(ctx, source, identity)
      ) {
        return 'evidence_unavailable'
      }
      if (identity.folderDocumentId) {
        const document = await ctx.db.get(identity.folderDocumentId)
        if (!document || document.userId !== userId || document.status !== 'success' || !documentMatchesSnapshot(document, source)
          || availableSince !== undefined && document.indexingStartedAt !== undefined && document.indexingStartedAt >= availableSince) return 'evidence_unavailable'
        dependencies?.add(document._id)
        dependencies?.add(document.folderId)
      }
      if (!(source.rightsStatus === 'permitted' && excerpt.rightsStatus === 'permitted' && excerpt.excerpt?.trim())
        && !(identity.origin === 'folder_document' && identity.folderDocumentId && source.contentHash && source.sourceRevision)) return 'unmeasurable_no_t0'
      sources.add(source._id)
      if (dependencies) for (const row of [claim, support, source, excerpt, identity]) dependencies.add(row._id)
      if (sources.size > 64) return 'evidence_unavailable'
    }
  }
  if (checkContents && await privacyDigest(manifest) !== pins.supportManifestDigest) return 'pins_mismatch'
  if (requireCanvasPayload || scope.contextPins.kind === 'session' && scope.contextPins.canvas) {
    const sourceRows = await Promise.all([...sources].map(id => ctx.db.get(id)))
    if (sourceRows.some(source => source?.rightsStatus !== 'permitted')) return 'provider_blocked'
    if (!validateAdaptiveProviderPayload({ learnerResponse: 'pending', challenge: item.prompt, evidence: claims.map(claim => claim.claim ?? ''),
      rubric: spec.payload.kind === 'bounded_rubric' ? spec.payload.criteria.map(criterion => criterion.description) : [] }).allowed) return 'provider_blocked'
  }
  if (checkDeliverySettings && !measurementDeliveryProviderAvailable(scoringBinding)) return 'provider_blocked'
  if (sourceSnapshotIds) for (const source of sources) sourceSnapshotIds.add(source)
  return null
}

export async function todayMeasurementCaseExposed(ctx: ReadCtx, userId: string, caseId: Id<'learnAssessmentCases'>, opportunityId: Id<'learnAssessmentOpportunities'>, bound = false) {
  for (const status of ['granted', 'acknowledged', 'known', 'possible', 'unknown'] as const) {
    if (bound) await requireLearnAuthorityReadRoom(ctx)
    const range = ctx.db.query('learnAssessmentExposures').withIndex('by_userId_and_caseId_and_status_and_assessmentOpportunityId', q =>
      q.eq('userId', userId).eq('caseId', caseId).eq('status', status).lt('assessmentOpportunityId', opportunityId))
    if (await range.first()) return true
    if (bound) await requireLearnAuthorityReadRoom(ctx)
    if (await ctx.db.query('learnAssessmentExposures').withIndex('by_userId_and_caseId_and_status_and_assessmentOpportunityId', q =>
      q.eq('userId', userId).eq('caseId', caseId).eq('status', status).gt('assessmentOpportunityId', opportunityId)).first()) return true
  }
  return false
}
