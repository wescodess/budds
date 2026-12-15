import { v } from 'convex/values'
import { makeFunctionReference } from 'convex/server'
import type { Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import { LEARN_MEASUREMENT_CAPABILITIES, LEARN_MEASUREMENT_STORAGE_LIMITS, type LearnMeasurementCollection } from '../../shared/learn-v2-measurement-storage-manifest'
import { PHASE_D_INSTRUCTIONAL_CASE_VALIDATION_PROMPT_VERSION } from './learnV2MeasurementItems'
import { deleteLearnCheckBatch } from './learnV2DelayedDelivery'
import { invalidateOpenTodayAdmissions } from './learnV2TodayAdmission'
import { readPostSealSourceLinks, purgePostSealSourceLink } from './learnV2PostSealRetention'
import { learnDueWorkEnabled } from './learnV2DueWorkQueue'
import { isLearnReadIncomplete } from './learnV2AuthorityReads'
import { retireLearnPlanPinWork } from './learnV2PlanPins'

const BATCH_SIZE = LEARN_MEASUREMENT_STORAGE_LIMITS.pageSize
const retireVoidCheckWork = makeFunctionReference<'mutation', {
  userId: string, learningVoidId: Id<'learningVoids'>, workId: Id<'learnMeasurementDueWork'>,
}, null>('learnV2MeasurementDueWork:retireVoidCheckWork')
export const measurementSourceValidator = v.union(
  v.object({ kind: v.literal('snapshot'), id: v.id('learnSourceSnapshots') }),
  v.object({ kind: v.literal('excerpt'), id: v.id('learnSourceExcerpts') }),
  v.object({ kind: v.literal('document'), id: v.id('documents') }),
  v.object({ kind: v.literal('folder'), id: v.id('folders') }),
)
type Source = import('convex/values').Infer<typeof measurementSourceValidator>
type Reference = { collection: LearnMeasurementCollection, id: Id<LearnMeasurementCollection> }

export async function readMeasurementSourceDescendants(ctx: QueryCtx | MutationCtx, userId: string, source: Source): Promise<Reference[]> {
  const artifacts = source.kind === 'snapshot'
    ? await ctx.db.query('learnArtifactSourceLinks').withIndex('by_userId_and_dependency_sourceSnapshotId_and_invalidatedAt', q => q.eq('userId', userId).eq('dependency.sourceSnapshotId', source.id).eq('invalidatedAt', undefined)).take(BATCH_SIZE)
    : source.kind === 'excerpt'
      ? await ctx.db.query('learnArtifactSourceLinks').withIndex('by_userId_and_dependency_sourceExcerptId_and_invalidatedAt', q => q.eq('userId', userId).eq('dependency.sourceExcerptId', source.id).eq('invalidatedAt', undefined)).take(BATCH_SIZE)
      : source.kind === 'document'
        ? await ctx.db.query('learnArtifactSourceLinks').withIndex('by_userId_and_dependency_documentId_and_invalidatedAt', q => q.eq('userId', userId).eq('dependency.documentId', source.id).eq('invalidatedAt', undefined)).take(BATCH_SIZE)
        : await ctx.db.query('learnArtifactSourceLinks').withIndex('by_userId_and_dependency_folderId_and_invalidatedAt', q => q.eq('userId', userId).eq('dependency.folderId', source.id).eq('invalidatedAt', undefined)).take(BATCH_SIZE)
  if (artifacts.length) return artifacts.map(row => ({ collection: 'learnArtifactSourceLinks', id: row._id }))
  const supports = source.kind === 'snapshot'
    ? await ctx.db.query('learnMeasurementSupports').withIndex('by_userId_and_sourceSnapshotId_and_invalidatedAt', q => q.eq('userId', userId).eq('sourceSnapshotId', source.id).eq('invalidatedAt', undefined)).take(BATCH_SIZE)
    : source.kind === 'excerpt'
      ? await ctx.db.query('learnMeasurementSupports').withIndex('by_userId_and_sourceExcerptId_and_invalidatedAt', q => q.eq('userId', userId).eq('sourceExcerptId', source.id).eq('invalidatedAt', undefined)).take(BATCH_SIZE)
      : []
  if (supports.length) return supports.map(row => ({ collection: 'learnMeasurementSupports', id: row._id }))
  const links = source.kind === 'snapshot'
    ? await ctx.db.query('learnResponseEvidenceLinks').withIndex('by_userId_and_dependency_sourceSnapshotId_and_invalidatedAt', q => q.eq('userId', userId).eq('dependency.sourceSnapshotId', source.id).eq('invalidatedAt', undefined)).take(BATCH_SIZE)
    : source.kind === 'document'
      ? await ctx.db.query('learnResponseEvidenceLinks').withIndex('by_userId_and_dependency_documentId_and_invalidatedAt', q => q.eq('userId', userId).eq('dependency.documentId', source.id).eq('invalidatedAt', undefined)).take(BATCH_SIZE)
      : source.kind === 'folder'
        ? await ctx.db.query('learnResponseEvidenceLinks').withIndex('by_userId_and_dependency_folderId_and_invalidatedAt', q => q.eq('userId', userId).eq('dependency.folderId', source.id).eq('invalidatedAt', undefined)).take(BATCH_SIZE)
        : []
  if (links.length) return links.map(row => ({ collection: 'learnResponseEvidenceLinks', id: row._id }))
  return (await readPostSealSourceLinks(ctx, userId, source)).map(row => ({ collection: 'learnPostSealSourceLinks', id: row._id }))
}

export const MEASUREMENT_REPORT_REVOCATION_PROBE_LIMITS = {
  maxFolders: 16,
  maxDocuments: 16,
  maxIdentitiesPerDocument: 8,
  maxSnapshotsPerIdentity: 8,
  maxExcerptsPerSnapshot: 8,
  maxArtifactLinksPerSource: 8,
  maxTotalSnapshots: 16,
  maxTotalExcerpts: 16,
} as const

export type MeasurementReportRevocationScope =
  | { kind: 'unbounded' }
  | { kind: 'document', documentId: Id<'documents'> }
  | { kind: 'folders', folderIds: readonly Id<'folders'>[], documentIds?: readonly Id<'documents'>[] }
  | { kind: 'sourceIdentity', sourceIdentityId: Id<'learnSourceIdentities'>, sourceSnapshotId?: Id<'learnSourceSnapshots'> }

type ProbeBudget = {
  snapshotsChecked: number
  excerptsChecked: number
  seenSnapshots: Set<string>
  seenExcerpts: Set<string>
}

async function hasMeasurementArtifactLink(ctx: QueryCtx | MutationCtx, userId: string, source: Source) {
  const limit = MEASUREMENT_REPORT_REVOCATION_PROBE_LIMITS.maxArtifactLinksPerSource
  const links = source.kind === 'snapshot'
    ? await ctx.db.query('learnArtifactSourceLinks').withIndex('by_userId_and_dependency_sourceSnapshotId_and_invalidatedAt', q => q.eq('userId', userId).eq('dependency.sourceSnapshotId', source.id).eq('invalidatedAt', undefined)).take(limit + 1)
    : source.kind === 'excerpt'
      ? await ctx.db.query('learnArtifactSourceLinks').withIndex('by_userId_and_dependency_sourceExcerptId_and_invalidatedAt', q => q.eq('userId', userId).eq('dependency.sourceExcerptId', source.id).eq('invalidatedAt', undefined)).take(limit + 1)
      : source.kind === 'document'
        ? await ctx.db.query('learnArtifactSourceLinks').withIndex('by_userId_and_dependency_documentId_and_invalidatedAt', q => q.eq('userId', userId).eq('dependency.documentId', source.id).eq('invalidatedAt', undefined)).take(limit + 1)
        : await ctx.db.query('learnArtifactSourceLinks').withIndex('by_userId_and_dependency_folderId_and_invalidatedAt', q => q.eq('userId', userId).eq('dependency.folderId', source.id).eq('invalidatedAt', undefined)).take(limit + 1)
  if (links.length > limit) return true
  for (const link of links) {
    const lineage = await ctx.db.get(link.lineageId)
    if (!lineage || lineage.userId !== userId) return true
    if (lineage.classification !== 'teaching' && lineage.classification !== 'genuine_personal_work') return true
    if (lineage.artifact.kind === 'measurement_item' || lineage.artifact.kind === 'scoring_spec') return true
  }
  return false
}

async function hasDirectMeasurementSourceDescendants(ctx: QueryCtx | MutationCtx, userId: string, source: Source) {
  const responseLink = source.kind === 'snapshot'
    ? await ctx.db.query('learnResponseEvidenceLinks').withIndex('by_userId_and_dependency_sourceSnapshotId_and_invalidatedAt', q => q.eq('userId', userId).eq('dependency.sourceSnapshotId', source.id).eq('invalidatedAt', undefined)).first()
    : source.kind === 'document'
      ? await ctx.db.query('learnResponseEvidenceLinks').withIndex('by_userId_and_dependency_documentId_and_invalidatedAt', q => q.eq('userId', userId).eq('dependency.documentId', source.id).eq('invalidatedAt', undefined)).first()
      : source.kind === 'folder'
        ? await ctx.db.query('learnResponseEvidenceLinks').withIndex('by_userId_and_dependency_folderId_and_invalidatedAt', q => q.eq('userId', userId).eq('dependency.folderId', source.id).eq('invalidatedAt', undefined)).first()
        : null
  if (responseLink) return true

  const support = source.kind === 'snapshot'
    ? await ctx.db.query('learnMeasurementSupports').withIndex('by_userId_and_sourceSnapshotId_and_invalidatedAt', q => q.eq('userId', userId).eq('sourceSnapshotId', source.id).eq('invalidatedAt', undefined)).first()
    : source.kind === 'excerpt'
      ? await ctx.db.query('learnMeasurementSupports').withIndex('by_userId_and_sourceExcerptId_and_invalidatedAt', q => q.eq('userId', userId).eq('sourceExcerptId', source.id).eq('invalidatedAt', undefined)).first()
      : null
  if (support) return true

  const postSeal = source.kind === 'snapshot'
    ? await ctx.db.query('learnPostSealSourceLinks').withIndex('by_userId_and_dependency_sourceSnapshotId_and_invalidatedAt', q => q.eq('userId', userId).eq('dependency.sourceSnapshotId', source.id).eq('invalidatedAt', undefined)).first()
    : source.kind === 'excerpt'
      ? await ctx.db.query('learnPostSealSourceLinks').withIndex('by_userId_and_dependency_sourceExcerptId_and_invalidatedAt', q => q.eq('userId', userId).eq('dependency.sourceExcerptId', source.id).eq('invalidatedAt', undefined)).first()
      : source.kind === 'document'
        ? await ctx.db.query('learnPostSealSourceLinks').withIndex('by_userId_and_dependency_documentId_and_invalidatedAt', q => q.eq('userId', userId).eq('dependency.documentId', source.id).eq('invalidatedAt', undefined)).first()
        : await ctx.db.query('learnPostSealSourceLinks').withIndex('by_userId_and_dependency_folderId_and_invalidatedAt', q => q.eq('userId', userId).eq('dependency.folderId', source.id).eq('invalidatedAt', undefined)).first()
  if (postSeal) return true

  return await hasMeasurementArtifactLink(ctx, userId, source)
}

async function snapshotHasMeasurementDescendants(ctx: QueryCtx | MutationCtx, userId: string, sourceSnapshotId: Id<'learnSourceSnapshots'>, budget: ProbeBudget) {
  const key = String(sourceSnapshotId)
  if (budget.seenSnapshots.has(key)) return false
  if (++budget.snapshotsChecked > MEASUREMENT_REPORT_REVOCATION_PROBE_LIMITS.maxTotalSnapshots) return true
  budget.seenSnapshots.add(key)

  if (await hasDirectMeasurementSourceDescendants(ctx, userId, { kind: 'snapshot', id: sourceSnapshotId })) return true

  const maxExcerpts = MEASUREMENT_REPORT_REVOCATION_PROBE_LIMITS.maxExcerptsPerSnapshot
  const excerpts = await ctx.db.query('learnSourceExcerpts')
    .withIndex('by_userId_and_sourceSnapshotId', q => q.eq('userId', userId).eq('sourceSnapshotId', sourceSnapshotId))
    .take(maxExcerpts + 1)
  if (excerpts.length > maxExcerpts) return true
  for (const excerpt of excerpts) {
    const excerptKey = String(excerpt._id)
    if (budget.seenExcerpts.has(excerptKey)) continue
    if (++budget.excerptsChecked > MEASUREMENT_REPORT_REVOCATION_PROBE_LIMITS.maxTotalExcerpts) return true
    budget.seenExcerpts.add(excerptKey)
    if (await hasDirectMeasurementSourceDescendants(ctx, userId, { kind: 'excerpt', id: excerpt._id })) return true
  }
  return false
}

async function sourceIdentityHasMeasurementDescendants(
  ctx: QueryCtx | MutationCtx,
  userId: string,
  sourceIdentityId: Id<'learnSourceIdentities'>,
  budget: ProbeBudget,
  sourceSnapshotId?: Id<'learnSourceSnapshots'>,
) {
  if (sourceSnapshotId && await snapshotHasMeasurementDescendants(ctx, userId, sourceSnapshotId, budget)) return true
  const maxSnapshots = MEASUREMENT_REPORT_REVOCATION_PROBE_LIMITS.maxSnapshotsPerIdentity
  const snapshots = await ctx.db.query('learnSourceSnapshots')
    .withIndex('by_userId_and_sourceIdentityId_and_revision', q => q.eq('userId', userId).eq('sourceIdentityId', sourceIdentityId))
    .take(maxSnapshots + 1)
  if (snapshots.length > maxSnapshots) return true
  for (const snapshot of snapshots) {
    if (await snapshotHasMeasurementDescendants(ctx, userId, snapshot._id, budget)) return true
  }
  return false
}

async function documentHasMeasurementDescendants(ctx: QueryCtx | MutationCtx, userId: string, documentId: Id<'documents'>, budget: ProbeBudget) {
  if (await hasDirectMeasurementSourceDescendants(ctx, userId, { kind: 'document', id: documentId })) return true
  const maxIdentities = MEASUREMENT_REPORT_REVOCATION_PROBE_LIMITS.maxIdentitiesPerDocument
  const identities = await ctx.db.query('learnSourceIdentities')
    .withIndex('by_userId_and_folderDocumentId', q => q.eq('userId', userId).eq('folderDocumentId', documentId))
    .take(maxIdentities + 1)
  if (identities.length > maxIdentities) return true
  for (const identity of identities) {
    if (await sourceIdentityHasMeasurementDescendants(ctx, userId, identity._id, budget)) return true
  }
  return false
}

async function hasMeasurementReportDescendants(
  ctx: QueryCtx | MutationCtx,
  userId: string,
  scope: MeasurementReportRevocationScope,
): Promise<boolean> {
  if (scope.kind === 'unbounded') return true
  const budget: ProbeBudget = { snapshotsChecked: 0, excerptsChecked: 0, seenSnapshots: new Set(), seenExcerpts: new Set() }
  if (scope.kind === 'document') {
    return await documentHasMeasurementDescendants(ctx, userId, scope.documentId, budget)
  }
  if (scope.kind === 'sourceIdentity') {
    return await sourceIdentityHasMeasurementDescendants(ctx, userId, scope.sourceIdentityId, budget, scope.sourceSnapshotId)
  }
  const uniqueFolders = [...new Set(scope.folderIds)]
  const uniqueDocuments = [...new Set(scope.documentIds ?? [])]
  if (uniqueFolders.length > MEASUREMENT_REPORT_REVOCATION_PROBE_LIMITS.maxFolders
    || uniqueDocuments.length > MEASUREMENT_REPORT_REVOCATION_PROBE_LIMITS.maxDocuments) return true
  for (const folderId of uniqueFolders) {
    // Deleting any folder that owns a Learning Void is Void deletion: keep full revocation.
    const learningVoid = await ctx.db.query('learningVoids')
      .withIndex('by_userId_and_folderId', q => q.eq('userId', userId).eq('folderId', folderId))
      .first()
    if (learningVoid) return true
    if (await hasDirectMeasurementSourceDescendants(ctx, userId, { kind: 'folder', id: folderId })) return true
  }
  for (const documentId of uniqueDocuments) {
    if (await documentHasMeasurementDescendants(ctx, userId, documentId, budget)) return true
  }
  return false
}

export async function revokeMeasurementReports(
  ctx: MutationCtx,
  userId: string,
  changedTodayDependencies?: readonly string[],
  scope: MeasurementReportRevocationScope = { kind: 'unbounded' },
  onWatermark?: () => Promise<void>,
) {
  const revokedAt = Date.now()
  const watermark = await ctx.db.query('learnMeasurementSourceWatermarks').withIndex('by_userId', q => q.eq('userId', userId)).first()
  if (watermark) await onWatermark?.()
  if (watermark?.todayLedgerId && changedTodayDependencies?.length)
    await invalidateOpenTodayAdmissions(ctx, userId, changedTodayDependencies, revokedAt, watermark.todayLedgerId)
  if (!watermark || (watermark.reportRevokedAt !== undefined && watermark.reportRevokedAt >= revokedAt)) return null
  if (!await hasMeasurementReportDescendants(ctx, userId, scope)) return null
  await ctx.db.patch(watermark._id, { reportRevokedAt: revokedAt })
  return revokedAt
}

export async function invalidateMeasurementReportRun(ctx: MutationCtx, runId: Id<'learnMeasurementReportRuns'>) {
  const run = await ctx.db.get(runId)
  if (run?.status === 'building' || run?.status === 'sealed') {
    await ctx.db.patch(run._id, { status: 'stale', reasonCode: 'source_invalidated' })
  }
}

export async function invalidateMeasurementReportRowsBatch(ctx: MutationCtx, userId: string, revokedAt?: number) {
  const rows = await ctx.db.query('learnMeasurementReportRows')
    .withIndex('by_userId_and_invalidatedAt_and_createdAt', q => {
      const active = q.eq('userId', userId).eq('invalidatedAt', undefined)
      return revokedAt === undefined ? active : active.lte('createdAt', revokedAt)
    }).take(BATCH_SIZE)
  for (const row of rows) {
    await invalidateMeasurementReportRun(ctx, row.reportRunId)
    await ctx.db.patch(row._id, { invalidatedAt: revokedAt ?? Date.now() })
  }
  return rows.length > 0
}

export async function deleteMeasurementReportRunsBatch(ctx: MutationCtx, userId: string) {
  const run = await ctx.db.query('learnMeasurementReportRuns').withIndex('by_userId', q => q.eq('userId', userId)).first()
  if (!run) return 0
  // Source rows belong to their learners; their cached snapshot still dies
  // with its requester-owned run. The exact parent index spans that roster.
  const rows = await ctx.db.query('learnMeasurementReportRows').withIndex('by_reportRunId_and_sequence', q => q.eq('reportRunId', run._id)).take(BATCH_SIZE)
  if (rows.length) {
    for (const row of rows) await ctx.db.delete(row._id)
    return rows.length
  }
  const cells = await ctx.db.query('learnMeasurementReportCells').withIndex('by_reportRunId_and_sequence', q => q.eq('reportRunId', run._id)).take(BATCH_SIZE)
  if (cells.length) {
    for (const cell of cells) await ctx.db.delete(cell._id)
    return cells.length
  }
  await ctx.db.delete(run._id)
  return 1
}

export async function invalidateMeasurementSourceBatch(ctx: MutationCtx, userId: string, source: Source) {
  const references = await readMeasurementSourceDescendants(ctx, userId, source)
  for (const reference of references) {
    if (reference.collection === 'learnPostSealSourceLinks') {
      await purgePostSealSourceLink(ctx, userId, reference.id as Id<'learnPostSealSourceLinks'>)
    }
    else if (reference.collection === 'learnArtifactSourceLinks') {
      const link = await ctx.db.get(reference.id as Id<'learnArtifactSourceLinks'>)
      if (!link || link.userId !== userId) continue
      const lineage = await ctx.db.get(link.lineageId)
      if (lineage?.userId === userId) await ctx.db.patch(lineage._id, { evidenceStatus: 'evidence_unavailable', invalidatedAt: Date.now() })
      await ctx.db.patch(link._id, { evidenceStatus: 'evidence_unavailable', invalidatedAt: Date.now(), dependency: undefined })
    }
    else if (reference.collection === 'learnMeasurementSupports') {
      const support = await ctx.db.get(reference.id as Id<'learnMeasurementSupports'>)
      if (!support || support.userId !== userId) continue
      const [item, spec, claim] = await Promise.all([ctx.db.get(support.itemId), ctx.db.get(support.scoringSpecId), ctx.db.get(support.claimId)])
      if (item?.userId === userId) {
        await ctx.db.patch(item._id, { evidenceStatus: 'evidence_unavailable', invalidatedAt: Date.now(), prompt: undefined, declaredStimulus: undefined, deliveredOptions: undefined })
        const family = await ctx.db.get(item.familyId)
        if (family?.userId === userId) {
          if (family.hasTodayAuthorities && family.evidenceStatus === 'available')
            await invalidateOpenTodayAdmissions(ctx, userId, [family._id], Date.now(), undefined)
          await ctx.db.patch(family._id, { evidenceStatus: 'evidence_unavailable', invalidatedAt: family.invalidatedAt ?? Date.now() })
        }
      }
      if (spec?.userId === userId) await ctx.db.patch(spec._id, { evidenceStatus: 'evidence_unavailable', invalidatedAt: Date.now(), payload: undefined, referenceSolution: undefined, derivation: undefined })
      if (claim?.userId === userId) await ctx.db.patch(claim._id, { evidenceStatus: 'evidence_unavailable', invalidatedAt: Date.now(), claim: undefined })
      await ctx.db.patch(support._id, { evidenceStatus: 'evidence_unavailable', invalidatedAt: Date.now() })
    }
    else {
      const link = await ctx.db.get(reference.id as Id<'learnResponseEvidenceLinks'>)
      if (!link || link.userId !== userId) continue
      const bodies = await ctx.db.query('learnResponseBodies').withIndex('by_userId_and_submissionId', q => q.eq('userId', userId).eq('submissionId', link.submissionId)).take(BATCH_SIZE)
      for (const body of bodies) await ctx.db.delete(body._id)
      const response = await ctx.db.get(link.submissionId)
      if (response?.userId === userId) await ctx.db.patch(response._id, {
        evidenceStatus: 'evidence_unavailable', invalidatedAt: Date.now(), currentEligibility: 'excluded',
        bodyAvailability: 'purged', bodyUnavailableReason: 'evidence_unavailable', bodyPurgedAt: Date.now(),
      })
      // Drain even malformed duplicate bodies before consuming the dependency.
      if (bodies.length < BATCH_SIZE) await ctx.db.patch(link._id, { evidenceStatus: 'evidence_unavailable', invalidatedAt: Date.now() })
    }
  }
  return references.length > 0
}

type VoidChild = 'learnMeasurementTodayWindowEvents' | 'learnMeasurementTodayAuthorities' | 'learnMeasurementDueWork' | 'learnPostSealSourceLinks' | 'learnPostSealHelpReceipts' | 'learnPostSealPracticeBindings' | 'learnPostSealTeachingSources' | 'learnMeasurementReportRows' | 'learnResponseBodies' | 'learnResponseEvidenceLinks' | 'learnResponseIntegrityEvents' | 'learnResponseCommandReceipts' | 'learnScoringExecutions' | 'learnResponses' | 'learnResponseSlots' | 'learnAssessmentOpportunities' | 'learnMeasurementAssignments' | 'learnMeasurementSupports' | 'learnMeasurementClaims' | 'learnMeasurementScoringSpecs' | 'learnMeasurementItems' | 'learnMeasurementFamilies' | 'learnMeasurementValidations' | 'learnMeasurementReportFacts'
const VOID_CHILDREN: VoidChild[] = ['learnMeasurementDueWork', 'learnPostSealSourceLinks', 'learnPostSealHelpReceipts', 'learnPostSealPracticeBindings', 'learnPostSealTeachingSources', 'learnResponseBodies', 'learnResponseEvidenceLinks', 'learnResponseIntegrityEvents', 'learnResponseCommandReceipts', 'learnScoringExecutions', 'learnResponses', 'learnResponseSlots', 'learnAssessmentOpportunities', 'learnMeasurementTodayAuthorities', 'learnMeasurementTodayWindowEvents', 'learnMeasurementAssignments', 'learnMeasurementSupports', 'learnMeasurementClaims', 'learnMeasurementScoringSpecs', 'learnMeasurementItems', 'learnMeasurementFamilies', 'learnMeasurementValidations', 'learnMeasurementReportFacts']
const readVoidOpportunities = (ctx: QueryCtx | MutationCtx, userId: string, learningVoidId: Id<'learningVoids'>) =>
  ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId_and_learningVoidId', q =>
    q.eq('userId', userId).eq('learningVoidId', learningVoidId)).take(BATCH_SIZE)

export async function readMeasurementVoidDescendants(ctx: QueryCtx | MutationCtx, userId: string, learningVoidId: Id<'learningVoids'>, table: VoidChild): Promise<Reference[]> {
  switch (table) {
    case 'learnMeasurementTodayWindowEvents': return (await ctx.db.query('learnMeasurementTodayWindowEvents').withIndex('by_userId_and_learningVoidId', q =>
      q.eq('userId', userId).eq('learningVoidId', learningVoidId)).take(BATCH_SIZE)).map(row => ({ collection: table, id: row._id }))
    case 'learnMeasurementTodayAuthorities': return (await ctx.db.query('learnMeasurementTodayAuthorities').withIndex('by_userId_and_learningVoidId', q =>
      q.eq('userId', userId).eq('learningVoidId', learningVoidId)).take(BATCH_SIZE)).map(row => ({ collection: table, id: row._id }))
    case 'learnMeasurementDueWork': return (await ctx.db.query('learnMeasurementDueWork').withIndex('by_userId_and_learningVoidId', q => q.eq('userId', userId).eq('learningVoidId', learningVoidId)).take(BATCH_SIZE)).map(row => ({ collection: table, id: row._id }))
    case 'learnPostSealSourceLinks': return (await ctx.db.query('learnPostSealSourceLinks').withIndex('by_userId_and_learningVoidId', q => q.eq('userId', userId).eq('learningVoidId', learningVoidId)).take(BATCH_SIZE)).map(row => ({ collection: table, id: row._id }))
    case 'learnPostSealHelpReceipts': return (await ctx.db.query('learnPostSealHelpReceipts').withIndex('by_userId_and_learningVoidId', q => q.eq('userId', userId).eq('learningVoidId', learningVoidId)).take(BATCH_SIZE)).map(row => ({ collection: table, id: row._id }))
    case 'learnPostSealPracticeBindings': return (await ctx.db.query('learnPostSealPracticeBindings').withIndex('by_userId_and_learningVoidId', q => q.eq('userId', userId).eq('learningVoidId', learningVoidId)).take(BATCH_SIZE)).map(row => ({ collection: table, id: row._id }))
    case 'learnPostSealTeachingSources': return (await ctx.db.query('learnPostSealTeachingSources').withIndex('by_userId_and_learningVoidId', q => q.eq('userId', userId).eq('learningVoidId', learningVoidId)).take(BATCH_SIZE)).map(row => ({ collection: table, id: row._id }))
    case 'learnMeasurementReportRows': return (await ctx.db.query('learnMeasurementReportRows').withIndex('by_userId_and_learningVoidId', q => q.eq('userId', userId).eq('learningVoidId', learningVoidId)).take(BATCH_SIZE)).map(row => ({ collection: table, id: row._id }))
    case 'learnResponseBodies': return (await ctx.db.query('learnResponseBodies').withIndex('by_userId_and_learningVoidId', q => q.eq('userId', userId).eq('learningVoidId', learningVoidId)).take(BATCH_SIZE)).map(row => ({ collection: table, id: row._id }))
    case 'learnResponseEvidenceLinks': return (await ctx.db.query('learnResponseEvidenceLinks').withIndex('by_userId_and_learningVoidId', q => q.eq('userId', userId).eq('learningVoidId', learningVoidId)).take(BATCH_SIZE)).map(row => ({ collection: table, id: row._id }))
    case 'learnResponseIntegrityEvents': return (await ctx.db.query('learnResponseIntegrityEvents').withIndex('by_userId_and_learningVoidId', q => q.eq('userId', userId).eq('learningVoidId', learningVoidId)).take(BATCH_SIZE)).map(row => ({ collection: table, id: row._id }))
    case 'learnResponseCommandReceipts': return (await ctx.db.query('learnResponseCommandReceipts').withIndex('by_userId_and_learningVoidId', q => q.eq('userId', userId).eq('learningVoidId', learningVoidId)).take(BATCH_SIZE)).map(row => ({ collection: table, id: row._id }))
    case 'learnScoringExecutions': return (await ctx.db.query('learnScoringExecutions').withIndex('by_userId_and_learningVoidId', q => q.eq('userId', userId).eq('learningVoidId', learningVoidId)).take(BATCH_SIZE)).map(row => ({ collection: table, id: row._id }))
    case 'learnResponses': return (await ctx.db.query('learnResponses').withIndex('by_userId_and_learningVoidId', q => q.eq('userId', userId).eq('learningVoidId', learningVoidId)).take(BATCH_SIZE)).map(row => ({ collection: table, id: row._id }))
    case 'learnResponseSlots': return (await ctx.db.query('learnResponseSlots').withIndex('by_userId_and_learningVoidId', q => q.eq('userId', userId).eq('learningVoidId', learningVoidId)).take(BATCH_SIZE)).map(row => ({ collection: table, id: row._id }))
    case 'learnAssessmentOpportunities': return (await readVoidOpportunities(ctx, userId, learningVoidId)).map(row => ({ collection: table, id: row._id }))
    case 'learnMeasurementAssignments': return (await ctx.db.query('learnMeasurementAssignments').withIndex('by_userId_and_learningVoidId', q => q.eq('userId', userId).eq('learningVoidId', learningVoidId)).take(BATCH_SIZE)).map(row => ({ collection: table, id: row._id }))
    case 'learnMeasurementSupports': return (await ctx.db.query('learnMeasurementSupports').withIndex('by_userId_and_learningVoidId', q => q.eq('userId', userId).eq('learningVoidId', learningVoidId)).take(BATCH_SIZE)).map(row => ({ collection: table, id: row._id }))
    case 'learnMeasurementClaims': return (await ctx.db.query('learnMeasurementClaims').withIndex('by_userId_and_learningVoidId', q => q.eq('userId', userId).eq('learningVoidId', learningVoidId)).take(BATCH_SIZE)).map(row => ({ collection: table, id: row._id }))
    case 'learnMeasurementScoringSpecs': return (await ctx.db.query('learnMeasurementScoringSpecs').withIndex('by_userId_and_learningVoidId', q => q.eq('userId', userId).eq('learningVoidId', learningVoidId)).take(BATCH_SIZE)).map(row => ({ collection: table, id: row._id }))
    case 'learnMeasurementItems': return (await ctx.db.query('learnMeasurementItems').withIndex('by_userId_and_learningVoidId', q => q.eq('userId', userId).eq('learningVoidId', learningVoidId)).take(BATCH_SIZE)).map(row => ({ collection: table, id: row._id }))
    case 'learnMeasurementFamilies': return (await ctx.db.query('learnMeasurementFamilies').withIndex('by_userId_and_learningVoidId', q => q.eq('userId', userId).eq('learningVoidId', learningVoidId)).take(BATCH_SIZE)).map(row => ({ collection: table, id: row._id }))
    case 'learnMeasurementValidations': return (await ctx.db.query('learnMeasurementValidations').withIndex('by_userId_and_learningVoidId', q => q.eq('userId', userId).eq('learningVoidId', learningVoidId)).take(BATCH_SIZE)).map(row => ({ collection: table, id: row._id }))
    case 'learnMeasurementReportFacts': return (await ctx.db.query('learnMeasurementReportFacts').withIndex('by_userId_and_learningVoidId', q => q.eq('userId', userId).eq('learningVoidId', learningVoidId)).take(BATCH_SIZE)).map(row => ({ collection: table, id: row._id }))
  }
}
export async function deleteMeasurementVoidBatch(ctx: MutationCtx, userId: string, learningVoidId: Id<'learningVoids'>, hasTodayAuthorities?: true) {
  const events = await ctx.db.query('learnActivityEvents').withIndex('by_userId_and_learningVoidId', q => q.eq('userId', userId).eq('learningVoidId', learningVoidId)).take(BATCH_SIZE)
  for (const event of events) await ctx.db.delete(event._id)
  if (events.length) return true
  for (const table of VOID_CHILDREN) {
    if ((table === 'learnMeasurementTodayAuthorities' || table === 'learnMeasurementTodayWindowEvents') && !hasTodayAuthorities) continue
    if (table === 'learnMeasurementDueWork') {
      const enabled = learnDueWorkEnabled()
      const rows = await ctx.db.query(table).withIndex('by_userId_and_learningVoidId', q =>
        q.eq('userId', userId).eq('learningVoidId', learningVoidId)).take(enabled ? 1 : BATCH_SIZE)
      for (const work of rows) {
        if (work.kind === 'plan_pin_release') await retireLearnPlanPinWork(ctx, work)
        else if (!enabled) await ctx.db.delete(work._id)
        else try {
          await ctx.runMutation(retireVoidCheckWork, { userId, learningVoidId, workId: work._id })
        } catch (error) {
          if (!isLearnReadIncomplete(error)) throw error
          await ctx.db.delete(work._id)
        }
      }
      if (rows.length) return true
      continue
    }
    if (table === 'learnAssessmentOpportunities') {
      const opportunities = await readVoidOpportunities(ctx, userId, learningVoidId)
      if (await deleteLearnCheckBatch(ctx, userId, opportunities, 'void_deleted')) return true
      continue
    }
    if (table === 'learnMeasurementValidations') {
      const validations = await ctx.db.query('learnMeasurementValidations').withIndex('by_userId_and_learningVoidId', q =>
        q.eq('userId', userId).eq('learningVoidId', learningVoidId)).take(BATCH_SIZE)
      const detachAllCaseValidations = Object.values(LEARN_MEASUREMENT_CAPABILITIES).some(Boolean)
      for (const validation of validations) {
        if (
          validation.subject.kind === 'case'
          && (detachAllCaseValidations || validation.promptVersion === PHASE_D_INSTRUCTIONAL_CASE_VALIDATION_PROMPT_VERSION)
        ) {
          const caseRow = await ctx.db.get(validation.subject.caseId)
          if (
            caseRow
            && caseRow.userId === userId
            && caseRow.usageClass !== 'measurement_reserved'
            && caseRow.reservedAt === undefined
            && caseRow.identityValidationId === validation._id
          ) {
            await ctx.db.patch(caseRow._id, {
              usageClass: 'unknown',
              identityValidationId: undefined,
            })
          }
        }
        await ctx.db.delete(validation._id)
      }
      if (validations.length) return true
      continue
    }
    const rows = await readMeasurementVoidDescendants(ctx, userId, learningVoidId, table)
    for (const row of rows) await ctx.db.delete(row.id)
    if (rows.length) return true
  }
  const exposures = await ctx.db.query('learnAssessmentExposures').withIndex('by_userId_and_learningVoidId', q => q.eq('userId', userId).eq('learningVoidId', learningVoidId)).take(BATCH_SIZE)
  for (const exposure of exposures) {
    const detached = { learningVoidId: undefined, blueprintRevisionId: undefined, objectiveId: undefined, studySessionId: undefined, assignmentId: undefined }
    await ctx.db.patch(exposure._id, exposure.practiceHelp ? detached : { ...detached, assessmentOpportunityId: undefined })
  }
  return exposures.length > 0
}

type ThreadChild = 'learnResponseBodies' | 'learnResponseEvidenceLinks' | 'learnResponseIntegrityEvents' | 'learnResponseCommandReceipts' | 'learnResponses' | 'learnResponseSlots'
const THREAD_CHILDREN: ThreadChild[] = ['learnResponseBodies', 'learnResponseEvidenceLinks', 'learnResponseIntegrityEvents', 'learnResponseCommandReceipts', 'learnResponses', 'learnResponseSlots']
export async function readMeasurementThreadDescendants(ctx: QueryCtx | MutationCtx, userId: string, threadId: Id<'learningThreads'>, table: ThreadChild): Promise<Reference[]> {
  switch (table) {
    case 'learnResponseBodies': return (await ctx.db.query('learnResponseBodies').withIndex('by_userId_and_threadId', q => q.eq('userId', userId).eq('threadId', threadId)).take(BATCH_SIZE)).map(row => ({ collection: table, id: row._id }))
    case 'learnResponseEvidenceLinks': return (await ctx.db.query('learnResponseEvidenceLinks').withIndex('by_userId_and_threadId', q => q.eq('userId', userId).eq('threadId', threadId)).take(BATCH_SIZE)).map(row => ({ collection: table, id: row._id }))
    case 'learnResponseIntegrityEvents': return (await ctx.db.query('learnResponseIntegrityEvents').withIndex('by_userId_and_threadId', q => q.eq('userId', userId).eq('threadId', threadId)).take(BATCH_SIZE)).map(row => ({ collection: table, id: row._id }))
    case 'learnResponseCommandReceipts': return (await ctx.db.query('learnResponseCommandReceipts').withIndex('by_userId_and_threadId', q => q.eq('userId', userId).eq('threadId', threadId)).take(BATCH_SIZE)).map(row => ({ collection: table, id: row._id }))
    case 'learnResponses': return (await ctx.db.query('learnResponses').withIndex('by_userId_and_threadId', q => q.eq('userId', userId).eq('threadId', threadId)).take(BATCH_SIZE)).map(row => ({ collection: table, id: row._id }))
    case 'learnResponseSlots': return (await ctx.db.query('learnResponseSlots').withIndex('by_userId_and_threadId', q => q.eq('userId', userId).eq('threadId', threadId)).take(BATCH_SIZE)).map(row => ({ collection: table, id: row._id }))
  }
}
export async function deleteMeasurementThreadBatch(ctx: MutationCtx, userId: string, threadId: Id<'learningThreads'>) {
  for (const table of THREAD_CHILDREN) {
    const rows = await readMeasurementThreadDescendants(ctx, userId, threadId, table)
    for (const row of rows) await ctx.db.delete(row.id)
    if (rows.length) return true
  }
  const exposures = await ctx.db.query('learnAssessmentExposures').withIndex('by_userId_and_threadId', q => q.eq('userId', userId).eq('threadId', threadId)).take(BATCH_SIZE)
  if (exposures.length) await invalidateOpenTodayAdmissions(ctx, userId, exposures.map(exposure => exposure._id))
  for (const exposure of exposures) await ctx.db.patch(exposure._id, { threadId: undefined, activityId: undefined })
  return exposures.length > 0
}
