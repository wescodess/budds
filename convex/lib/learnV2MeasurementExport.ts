import { personalArchiveRows } from './learnV2PilotBoundary'
import { personalOwnerPage } from './learnV2PersonalExportPage'
import type { Doc, Id } from '../_generated/dataModel'
import { getLiveFolder } from './folderAncestry'
import type { QueryCtx } from '../_generated/server'
import { LEARN_MEASUREMENT_STORAGE_LIMITS, LEARN_MEASUREMENT_STORAGE_MANIFEST, type LearnMeasurementCollection } from '../../shared/learn-v2-measurement-storage-manifest'
import { isExpiredLearnRejectionReceipt } from '../../shared/learn-v2-responses'

type ExportRow = Record<string, unknown> & { _id: Id<LearnMeasurementCollection> }
type MeasurementQueryCollection = Exclude<LearnMeasurementCollection, 'learnResponseCommandReceipts'>
type WithheldCollection = Extract<typeof LEARN_MEASUREMENT_STORAGE_MANIFEST[number], { export: 'withheld' }>['table']
const withheldCollections = new Set<string>(LEARN_MEASUREMENT_STORAGE_MANIFEST.filter(entry => entry.export === 'withheld').map(entry => entry.table))

export function withholdsMeasurementExport(collection: string): collection is WithheldCollection {
  return withheldCollections.has(collection)
}

const metadataFields = {
  learnPostSealTeachingSources: ['assessmentOpportunityId', 'submissionId', 'attemptId', 'evidenceStatus', 'invalidatedAt'],
  learnPostSealPracticeBindings: ['assessmentOpportunityId', 'submissionId', 'responseSlotId', 'evidenceStatus', 'invalidatedAt'],
  learnPostSealHelpReceipts: ['submissionId', 'responseSlotId', 'expectedRevision', 'kind', 'authorizationId', 'deliveredAt', 'assistanceSequence', 'evidenceStatus', 'invalidatedAt'],
  learnPostSealSourceLinks: ['evidenceStatus', 'invalidatedAt'],
  // nextId is private lineage linkage and is intentionally withheld.
  learnArtifactLineages: ['lineageVersion', 'classification', 'derivation', 'evidenceStatus', 'invalidatedAt'],
  learnArtifactLineageOrigins: ['transformation'],
  learnArtifactCaseBindings: [],
  learnArtifactValidations: ['decision', 'coverage', 'evidenceStatus', 'invalidatedAt'],
  learnSeparationProofs: ['decision', 'coverage'],
  learnArtifactSourceLinks: ['evidenceStatus', 'invalidatedAt'],
  learnAssessmentCatalogs: ['catalogRevision', 'instrumentationEpoch', 'historyCompleteness'],
  learnAssessmentCases: ['usageClass', 'reservedAt'],
  learnMeasurementFamilies: ['revision', 'recordRevision', 'status', 'evidenceStatus'],
  learnMeasurementItems: ['revision', 'status', 'evidenceStatus'],
  learnMeasurementScoringSpecs: ['revision', 'evidenceStatus'],
  learnMeasurementClaims: ['revision', 'evidenceStatus'],
  learnMeasurementSupports: ['supportRevision', 'evidenceStatus'],
  learnMeasurementValidations: ['check', 'decision', 'evidenceStatus'],
  learnMeasurementAssignments: ['learningVoidId', 'epoch', 'flow', 'entryPoint', 'status', 'protocolStatus', 'historyStatus', 'enrollmentAt', 'evidenceStatus'],
  learnAssessmentOpportunities: ['learningVoidId', 'assignmentId', 'horizonDays', 'phase', 'revision', 'operationalEligibility', 'dueAt', 'openAt', 'closeAt', 'eligibleAt', 'submissionId', 'authoritativeAttemptId', 'checkSequence', 'originalSlot', 'deliveryPins', 'evidenceStatus'],
  learnAssessmentExposures: ['purpose', 'status', 'serverTime', 'observedAt', 'assessmentOpportunityId', 'policyVersion'],
  learnResponseSlots: ['learningVoidId', 'threadId', 'stage', 'revision', 'status', 'submissionId', 'confidenceRequested', 'feedbackMode', 'evaluationStatus', 'evidenceStatus'],
  learnResponses: ['learningVoidId', 'threadId', 'assessmentOpportunityId', 'responseSlotId', 'acceptedAt', 'confidence', 'responseContractVersion', 'responseContextVersion', 'flow', 'baselineEpoch', 'measurementContext', 'disclosurePolicyVersion', 'bodyAvailability', 'bodyUnavailableReason', 'bodyPurgedAt', 'currentEligibility', 'evidenceStatus'],
  learnResponseBodies: [],
  learnResponseEvidenceLinks: ['submissionId', 'evidenceStatus', 'invalidatedAt'],
  learnResponseIntegrityEvents: ['submissionId', 'sequence', 'kind', 'effectiveAt', 'policyVersion'],
  learnScoringExecutions: ['submissionId', 'assessmentOpportunityId', 'outcome', 'committedAt', 'authoritativeAttemptId', 'evidenceStatus'],
  learnMeasurementReportFacts: ['learningVoidId', 'sequence', 'epoch', 'factVersion', 'occurredAt'],
  learnMeasurementSourceWatermarks: ['sequence', 'sourceVersion', 'historyCoverage'],
} as const satisfies Record<Exclude<MeasurementQueryCollection, WithheldCollection | 'learnPilotStimulusExposures'>, readonly string[]>

function projectResponseMetadata(row: Doc<'learnResponses'>) {
  const assistance = row.assistanceSnapshot
  return {
    assistance: {
      policyVersion: assistance.policyVersion, state: assistance.state,
      substantiveHintUsedAt: assistance.substantiveHintUsedAt, answerRevealedAt: assistance.answerRevealedAt,
      priorExposure: assistance.priorExposure, outsideHelp: assistance.outsideHelp,
      pasteObserved: assistance.pasteObserved, focusLossObserved: assistance.focusLossObserved,
      instrumentationVersion: assistance.instrumentationVersion, instrumentationProvenance: assistance.instrumentationProvenance,
    },
    validity: {
      policyVersion: row.validitySnapshot.policyVersion, status: row.validitySnapshot.status,
      measurementEligible: row.validitySnapshot.measurementEligible, masteryEligible: row.validitySnapshot.masteryEligible,
      exclusionReasons: row.validitySnapshot.exclusionReasons,
    },
  }
}

async function bodyIsAvailable(ctx: QueryCtx, userId: string, body: Doc<'learnResponseBodies'>) {
  const response = await ctx.db.get(body.submissionId)
  if (!response || response.userId !== userId || response.bodyAvailability !== 'available'
    || response.evidenceStatus !== 'available' || body.payloadDigest !== response.payloadDigest
    || body.payloadBytes > LEARN_MEASUREMENT_STORAGE_LIMITS.maxResponseBytes) return false
  if (response.scopeKind === 'v2') {
    if (!('learningVoidId' in body) || body.learningVoidId !== response.learningVoidId) return false
    const aggregate = await ctx.db.get(response.learningVoidId)
    if (!aggregate || aggregate.userId !== userId) return false
  }
  else {
    if (!('threadId' in body) || body.threadId !== response.threadId) return false
    const aggregate = await ctx.db.get(response.threadId)
    if (!aggregate || aggregate.userId !== userId || aggregate.deletionStartedAt !== undefined) return false
  }
  const links = await ctx.db.query('learnResponseEvidenceLinks')
    .withIndex('by_userId_and_submissionId', q => q.eq('userId', userId).eq('submissionId', response._id))
    .take(LEARN_MEASUREMENT_STORAGE_LIMITS.maxSourceDependencies + 1)
  if (links.length > LEARN_MEASUREMENT_STORAGE_LIMITS.maxSourceDependencies) return false
  for (const link of links) {
    if (link.evidenceStatus !== 'available' || link.invalidatedAt !== undefined) return false
    const dependency = link.dependency
    if (dependency.kind === 'snapshot') {
      const source = await ctx.db.get(dependency.sourceSnapshotId)
      if (!source || source.userId !== userId || (source.effectiveStatus ?? source.status) !== 'user_accepted'
        || source.evidencePurgedAt !== undefined || source.revision !== dependency.sourceSnapshotRevision
        || (source.recordRevision ?? 1) !== dependency.sourceRecordRevision) return false
    }
    else if (dependency.kind === 'document') {
      const source = await ctx.db.get(dependency.documentId)
      if (!source || source.userId !== userId || source.status !== 'success' || source.sourceRevision !== dependency.sourceRevision) return false
    }
    else {
      const source = await getLiveFolder(ctx, userId, dependency.folderId)
      if (!source) return false
    }
  }
  return true
}

function projectBody(payload: Doc<'learnResponseBodies'>['payload']) {
  switch (payload.kind) {
    case 'text': return { kind: payload.kind, text: payload.text }
    case 'keyed': return { kind: payload.kind, keys: payload.keys }
    case 'numeric': return { kind: payload.kind, value: payload.value, unit: payload.unit }
    case 'ordered': return { kind: payload.kind, entries: payload.entries }
    case 'source_comparison': return { kind: payload.kind, comparison: payload.comparison }
  }
}

export async function exportMeasurementPage(
  ctx: QueryCtx, userId: string, collection: MeasurementQueryCollection,
  paginationOpts: { cursor: string | null, numItems: number },
  pilotPartition = false,
) {
  if (collection === 'learnPilotStimulusExposures') {
    const result = await ctx.db.query(collection).withIndex('by_userId', q => q.eq('userId', userId)).paginate(paginationOpts)
    const rows = await personalArchiveRows(ctx, userId, collection, result.page)
    return { ...result, page: rows.map(({ _id, _creationTime, stimulusHash }) => ({ _id, _creationTime, stimulusHash })) as ExportRow[] }
  }
  if (collection === 'learnMeasurementReportCells' || collection === 'learnMeasurementReportRows'
    || collection === 'learnMeasurementReportRuns' || collection === 'learnMeasurementTodayWindowEvents') {
    return { page: [], isDone: true, continueCursor: '' }
  }
  if (collection === 'learnMeasurementDueWork') {
    const result = await personalOwnerPage(ctx, userId, collection, paginationOpts, pilotPartition)
    return { ...result, page: [] }
  }
  const result = await ctx.db.query(collection)
    .withIndex('by_userId', q => q.eq('userId', userId)).paginate(paginationOpts)
  if (withholdsMeasurementExport(collection)) return { ...result, page: [] }
  const fields = metadataFields[collection]
  const page: ExportRow[] = []
  const rows = await personalArchiveRows(ctx, userId, collection, result.page)
  for (const row of rows) {
    if ('fact' in row && row.fact.kind === 'scope_retired') continue
    const projected: ExportRow = collection === 'learnMeasurementSourceWatermarks'
      ? { _id: row._id } : { _id: row._id, _creationTime: row._creationTime, createdAt: row.createdAt }
    const record = row as unknown as Record<string, unknown>
    for (const field of fields) if (record[field] !== undefined) projected[field] = record[field]
    if (collection === 'learnResponses') Object.assign(projected, projectResponseMetadata(row as Doc<'learnResponses'>))
    if (collection === 'learnResponseBodies') {
      const body = row as Doc<'learnResponseBodies'>
      projected.submissionId = body.submissionId
      if (await bodyIsAvailable(ctx, userId, body)) {
        projected.bodyAvailability = 'available'
        projected.payload = projectBody(body.payload)
      }
      else {
        projected.bodyAvailability = 'unavailable'
        projected.bodyUnavailableReason = 'evidence_unavailable'
      }
    }
    page.push(projected)
  }
  return { ...result, page }
}

export async function exportResponseReceiptPage(
  ctx: QueryCtx, userId: string, paginationOpts: { cursor: string | null, numItems: number }, rejectionCutoff?: number,
) {
  const result = await ctx.db.query('learnResponseCommandReceipts')
    .withIndex('by_userId', q => q.eq('userId', userId)).paginate(paginationOpts)
  const page: ExportRow[] = []
  const rows = await personalArchiveRows(ctx, userId, 'learnResponseCommandReceipts', result.page)
  for (const receipt of rows) {
    if (receipt.result.kind === 'rejected'
      && (rejectionCutoff === undefined || isExpiredLearnRejectionReceipt(receipt, rejectionCutoff))) continue
    const projected: ExportRow = { _id: receipt._id, _creationTime: receipt._creationTime,
      createdAt: receipt.createdAt, commandVersion: receipt.commandVersion }
    if ('expiresAt' in receipt && receipt.expiresAt !== undefined) projected.expiresAt = receipt.expiresAt
    if (receipt.result.kind === 'terminalized') projected.result = {
      kind: receipt.result.kind, target: receipt.result.target, revision: receipt.result.revision,
      reasonCode: receipt.result.reasonCode, terminalizedAt: receipt.result.terminalizedAt,
    }
    page.push(projected)
  }
  return { ...result, page }
}
