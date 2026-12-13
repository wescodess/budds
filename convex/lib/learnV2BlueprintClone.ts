import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx } from '../_generated/server'
import { LEARN_V2_BLUEPRINT_LIMITS } from '../../shared/learn-v2-blueprint'
import { HAS_PHASE_E_CAPABILITIES, LEARN_PHASE_E_CAPABILITIES } from '../../shared/learn-phase-e-capabilities'
import { HAS_PHASE_G_CAPABILITIES } from '../../shared/learn-phase-g-capabilities'
import { inheritConceptMappingsForClonedObjectiveInTx } from './learnConceptLineage'
import {
  hasAnyRetainedPublicSourceAuthority,
  hasPublicEvidence,
  hasStoredPublicSourceProvenance,
  isIdentityOnlyLegacyPublicSnapshot,
  isPublicEvidenceWithdrawn,
} from './learnPhaseGSourceAuthority'
import { sanitizePublicSourceLocator } from './learnV2SourceSanitization'

function stored<T extends { _id: unknown, _creationTime: unknown }>(row: T) {
  const { _id: _id, _creationTime: _creationTime, ...value } = row
  return value
}

export type CloneBlueprintObjectiveOverride = Partial<
  Pick<Doc<'learnObjectives'>, 'title' | 'capability' | 'depth' | 'assessmentContract'>
>

export type CloneBlueprintChildrenOptions = {
  now?: number
  targetRecordRevision?: number
  objectiveOverrides?: ReadonlyMap<string, CloneBlueprintObjectiveOverride>
}

export async function cloneBlueprintChildren(
  ctx: MutationCtx,
  userId: string,
  source: Doc<'learnBlueprintRevisions'>,
  targetId: Id<'learnBlueprintRevisions'>,
  options?: CloneBlueprintChildrenOptions,
) {
  const conceptIdentityEnabled = HAS_PHASE_E_CAPABILITIES && LEARN_PHASE_E_CAPABILITIES.conceptIdentity
  const milestones = await ctx.db.query('learnMilestones')
    .withIndex('by_userId_and_blueprintRevisionId_and_order', q => q.eq('userId', userId).eq('blueprintRevisionId', source._id))
    .take(LEARN_V2_BLUEPRINT_LIMITS.maximumMilestones + 1)
  if (milestones.length > LEARN_V2_BLUEPRINT_LIMITS.maximumMilestones) throw new Error('Blueprint milestone set exceeds its bounded contract')
  const objectives = await ctx.db.query('learnObjectives')
    .withIndex('by_userId_and_blueprintRevisionId_and_order', q => q.eq('userId', userId).eq('blueprintRevisionId', source._id))
    .take(LEARN_V2_BLUEPRINT_LIMITS.maximumObjectives + 1)
  if (objectives.length > LEARN_V2_BLUEPRINT_LIMITS.maximumObjectives) throw new Error('Blueprint objective set exceeds its bounded contract')

  const acceptedSources = await ctx.db.query('learnSourceSnapshots')
    .withIndex('by_userId_and_blueprintRevisionId_and_status', q => q.eq('userId', userId).eq('blueprintRevisionId', source._id).eq('status', 'user_accepted'))
    .take(LEARN_V2_BLUEPRINT_LIMITS.maximumAcceptedSources + 1)
  if (acceptedSources.length > LEARN_V2_BLUEPRINT_LIMITS.maximumAcceptedSources) throw new Error('Blueprint accepted source set exceeds its bounded contract')
  const sourceRows = new Map(acceptedSources.map(row => [String(row._id), row]))
  for (const sourceId of source.generationSupportingSourceSnapshotIds ?? []) {
    const row = await ctx.db.get(sourceId)
    if (!row || row.userId !== userId || row.blueprintRevisionId !== source._id) throw new Error('Blueprint supporting source scope mismatch')
    sourceRows.set(String(row._id), row)
  }
  const objectiveLinks = new Map<string, Doc<'learnObjectiveSources'>[]>()
  let sourceLinkCount = 0
  for (const objective of objectives) {
    const links = await ctx.db.query('learnObjectiveSources')
      .withIndex('by_userId_and_objectiveId_and_sourceSnapshotId', q => q.eq('userId', userId).eq('objectiveId', objective._id))
      .take(LEARN_V2_BLUEPRINT_LIMITS.maximumSourcesPerObjective + 1)
    if (links.length > LEARN_V2_BLUEPRINT_LIMITS.maximumSourcesPerObjective) throw new Error('Blueprint objective source set exceeds its bounded contract')
    sourceLinkCount += links.length
    objectiveLinks.set(String(objective._id), links)
    for (const link of links) {
      const row = await ctx.db.get(link.sourceSnapshotId)
      if (!row || row.userId !== userId || row.blueprintRevisionId !== source._id) throw new Error('Blueprint objective source scope mismatch')
      sourceRows.set(String(row._id), row)
    }
  }
  if (sourceLinkCount > LEARN_V2_BLUEPRINT_LIMITS.maximumObjectiveSourceLinks) throw new Error('Blueprint objective source set exceeds its bounded contract')

  const sourceIds = new Map<string, Id<'learnSourceSnapshots'>>()
  const withdrawnCloneIds = new Set<string>()
  const clonedExcerptsBySnapshotId = new Map<string, Id<'learnSourceExcerpts'>[]>()
  const hasCandidatePublicSnapshot = !HAS_PHASE_G_CAPABILITIES && [...sourceRows.values()].some(
    snapshot => snapshot.evidencePurgedAt === undefined
      && snapshot.rightsStatus !== 'prohibited'
      && (snapshot.effectiveStatus ?? snapshot.status) !== 'unavailable'
      && (hasPublicEvidence(snapshot) || isIdentityOnlyLegacyPublicSnapshot(snapshot)),
  )
  const hasRetainedAuthority = hasCandidatePublicSnapshot && await hasAnyRetainedPublicSourceAuthority(ctx)
  for (const sourceSnapshot of sourceRows.values()) {
    const { folderManifestId: _folderManifestId, ...sourceValue } = stored(sourceSnapshot)
    const { hasPhaseEDependencies: _hasPhaseEDependencies, ...cleanSourceValue } = sourceValue
    const cloneNow = options?.now ?? Date.now()
    const needsCanonicalRightsCheck = HAS_PHASE_G_CAPABILITIES
      || hasRetainedAuthority
      || hasStoredPublicSourceProvenance(sourceSnapshot)
    const isWithdrawn = sourceSnapshot.evidencePurgedAt !== undefined
      || sourceSnapshot.rightsStatus === 'prohibited'
      || (sourceSnapshot.effectiveStatus ?? sourceSnapshot.status) === 'unavailable'
      || (needsCanonicalRightsCheck && await isPublicEvidenceWithdrawn(ctx, sourceSnapshot))
    if (isWithdrawn) {
      const cloneId = await ctx.db.insert('learnSourceSnapshots', {
        ...(conceptIdentityEnabled ? cleanSourceValue : sourceValue),
        blueprintRevisionId: targetId,
        status: ['user_accepted', 'rejected'].includes(sourceSnapshot.status) ? sourceSnapshot.status : 'unavailable',
        effectiveStatus: 'unavailable',
        rightsStatus: 'prohibited',
        unavailableReason: sourceSnapshot.unavailableReason ?? 'policy_denied',
        privateLocator: undefined,
        publicLocator: sanitizePublicSourceLocator(sourceSnapshot.publicLocator),
        ...(sourceSnapshot.publicRightsKey !== undefined ? { publicRightsKey: 'purged' } : {}),
        ...(sourceSnapshot.hasRedirectHops !== undefined ? { hasRedirectHops: undefined } : {}),
        objectKey: undefined,
        folderId: undefined,
        filename: undefined,
        evidencePurgedAt: sourceSnapshot.evidencePurgedAt ?? cloneNow,
        createdAt: cloneNow,
        updatedAt: cloneNow,
      })
      sourceIds.set(String(sourceSnapshot._id), cloneId)
      withdrawnCloneIds.add(String(cloneId))
      continue
    }
    const cloneId = await ctx.db.insert('learnSourceSnapshots', {
      ...(conceptIdentityEnabled ? cleanSourceValue : sourceValue),
      blueprintRevisionId: targetId,
      createdAt: cloneNow,
      updatedAt: cloneNow,
    })
    sourceIds.set(String(sourceSnapshot._id), cloneId)
    const excerpts = await ctx.db.query('learnSourceExcerpts')
      .withIndex('by_userId_and_sourceSnapshotId', q => q.eq('userId', userId).eq('sourceSnapshotId', sourceSnapshot._id))
      .take(2)
    if (excerpts.length > 1) throw new Error('Source excerpt set exceeds its bounded contract')
    const clonedExcerptIds: Id<'learnSourceExcerpts'>[] = []
    for (const excerpt of excerpts) {
      const excerptValue = stored(excerpt)
      const { hasPhaseEDependencies: _excerptHasPhaseEDeps, ...cleanExcerptValue } = excerptValue
      const clonedExcerptId = await ctx.db.insert('learnSourceExcerpts', {
        ...(conceptIdentityEnabled ? cleanExcerptValue : excerptValue),
        sourceSnapshotId: cloneId,
      })
      clonedExcerptIds.push(clonedExcerptId)
    }
    if (conceptIdentityEnabled && clonedExcerptIds.length > 0) {
      clonedExcerptsBySnapshotId.set(String(cloneId), clonedExcerptIds)
    }
  }

  const milestoneIds = new Map<string, Id<'learnMilestones'>>()
  for (const milestone of milestones) {
    const cloneId = await ctx.db.insert('learnMilestones', { ...stored(milestone), blueprintRevisionId: targetId })
    milestoneIds.set(String(milestone._id), cloneId)
  }

  const objectiveIds = new Map<string, Id<'learnObjectives'>>()
  for (const objective of objectives) {
    const milestoneId = objective.milestoneId && milestoneIds.get(String(objective.milestoneId))
    if (objective.milestoneId && !milestoneId) throw new Error('Blueprint objective milestone scope mismatch')
    const override = conceptIdentityEnabled
      ? (options?.objectiveOverrides?.get(String(objective._id))
        ?? (objective.stableKey ? options?.objectiveOverrides?.get(objective.stableKey) : undefined))
      : undefined
    const cloneId = await ctx.db.insert('learnObjectives', {
      ...stored(objective),
      ...(override ?? {}),
      blueprintRevisionId: targetId,
      milestoneId,
      ...(conceptIdentityEnabled ? { sourceClonedFromObjectiveId: objective._id } : {}),
    })
    objectiveIds.set(String(objective._id), cloneId)
  }

  for (const objective of objectives) {
    const objectiveId = objectiveIds.get(String(objective._id))!
    const prerequisites = await ctx.db.query('learnObjectivePrerequisites')
      .withIndex('by_userId_and_blueprintRevisionId_and_objectiveId', q => q.eq('userId', userId).eq('blueprintRevisionId', source._id).eq('objectiveId', objective._id))
      .take(LEARN_V2_BLUEPRINT_LIMITS.maximumPrerequisiteEdges + 1)
    if (prerequisites.length > LEARN_V2_BLUEPRINT_LIMITS.maximumPrerequisiteEdges) throw new Error('Blueprint prerequisite set exceeds its bounded contract')
    for (const edge of prerequisites) {
      const prerequisiteObjectiveId = objectiveIds.get(String(edge.prerequisiteObjectiveId))
      if (!prerequisiteObjectiveId) throw new Error('Blueprint prerequisite scope mismatch')
      await ctx.db.insert('learnObjectivePrerequisites', { userId, blueprintRevisionId: targetId, objectiveId, prerequisiteObjectiveId })
    }
    const clonedSupportingSnapshotIds: Id<'learnSourceSnapshots'>[] = []
    const clonedSupportingExcerptIds: Id<'learnSourceExcerpts'>[] = []
    for (const link of objectiveLinks.get(String(objective._id)) ?? []) {
      const sourceSnapshotId = sourceIds.get(String(link.sourceSnapshotId))
      if (!sourceSnapshotId) throw new Error('Blueprint objective source scope mismatch')
      await ctx.db.insert('learnObjectiveSources', { userId, objectiveId, sourceSnapshotId, coverage: link.coverage })
      if (conceptIdentityEnabled && link.coverage !== 'gap' && !withdrawnCloneIds.has(String(sourceSnapshotId))) {
        clonedSupportingSnapshotIds.push(sourceSnapshotId)
        for (const excerptId of clonedExcerptsBySnapshotId.get(String(sourceSnapshotId)) ?? []) {
          clonedSupportingExcerptIds.push(excerptId)
        }
      }
    }
    if (conceptIdentityEnabled) {
      const clonedObjective = await ctx.db.get(objectiveId)
      if (clonedObjective) {
        await inheritConceptMappingsForClonedObjectiveInTx(ctx, userId, {
          sourceObjective: objective,
          targetObjective: clonedObjective,
          targetBlueprintRecordRevision: options?.targetRecordRevision ?? 1,
          learningVoidId: source.learningVoidId,
          supportingSourceSnapshotIds: clonedSupportingSnapshotIds,
          supportingSourceExcerptIds: clonedSupportingExcerptIds,
          now: options?.now,
        })
      }
    }
  }

  return sourceIds
}
