import { ConvexError, type GenericValidator } from 'convex/values'
import { LEARN_MEASUREMENT_CAPABILITIES } from '../../shared/learn-v2-measurement-storage-manifest'
import { PILOT_GENERATION_OFF } from '../../shared/learn-v2-pilot-space'
import type { Doc, Id, TableNames } from '../_generated/dataModel'
import type { QueryCtx } from '../_generated/server'
import schema from '../schema'
import { EQUAL_GROUPS_PACK } from './learnV2EqualGroupsPack'

export const PILOT_SPACE_TITLE = 'Equal Groups pilot'
export const PILOT_SCOPE_READ_LIMIT = 512

type ReadCtx = Pick<QueryCtx, 'db'>
export type PilotTarget = { table: string, id: string }

// These fields identify a resource's enclosing space, including legacy copies.
// Discover the table from the schema because names such as roomId are shared.
const parentFields = new Set([
  'pilotSpaceId', 'learningVoidId', 'folderId', 'parentId', 'studyPlanRevisionId', 'studySessionId',
  'sessionContentId', 'sessionContentClaimId', 'blueprintRevisionId', 'objectiveId', 'sourceSnapshotId',
  'sourceIdentityId', 'manifestId', 'threadId', 'activityId', 'assessmentOpportunityId', 'submissionId',
  'assignmentId', 'practiceBindingId', 'responseSlotId', 'courseId', 'sectionId', 'sourceSectionId',
  'quizId', 'questionId', 'attemptId', 'documentId', 'sourceDocumentId', 'conversationId', 'roomId',
  'setId', 'versionId', 'sourceVersionId', 'flashcardRoomCardId', 'audioOverviewId', 'overviewId',
  'jobId', 'episodeId', 'sceneId', 'interjectionId', 'artifactId',
  'familyId', 'itemId', 'scoringSpecId', 'alignmentId',
])

function* targets(validator: GenericValidator, value: unknown): Generator<PilotTarget> {
  if (value === undefined || value === null) return
  switch (validator.kind) {
    case 'id':
      if (typeof value === 'string') yield { table: validator.tableName, id: value }
      break
    case 'object':
      if (typeof value !== 'object' || Array.isArray(value)) break
      for (const [field, fieldType] of Object.entries(validator.fields)) {
        yield* targets(fieldType, (value as Record<string, unknown>)[field])
      }
      break
    case 'union':
      for (const member of validator.members) yield* targets(member, value)
      break
    case 'array':
      if (Array.isArray(value)) for (const member of value) yield* targets(validator.element, member)
      break
    case 'record':
      if (typeof value !== 'object' || Array.isArray(value)) break
      for (const [key, member] of Object.entries(value)) {
        yield* targets(validator.key, key)
        yield* targets(validator.value, member)
      }
      break
  }
}

function structuralParents(table: string, validator: GenericValidator): [string, GenericValidator][] {
  if (validator.kind === 'union') return validator.members.flatMap(member => structuralParents(table, member))
  return validator.kind === 'object' ? Object.entries(validator.fields).filter(([field]) =>
    parentFields.has(field) || table === 'audioOverviewUploadClaims' && (field === 'taskId' || field === 'jobTurnId')) : []
}

const parents = new Map(Object.entries(schema.tables).map(([table, definition]) => [table, structuralParents(table, definition.validator)]))
const scopedTables = new Set(['folders', 'learningVoids'])
let discovered = true
while (discovered) {
  discovered = false
  for (const [table, fields] of parents) {
    if (scopedTables.has(table) || !fields.some(([, field]) => field.kind === 'id' && scopedTables.has(field.tableName))) continue
    scopedTables.add(table)
    discovered = true
  }
}

export function isPilotScopedTable(table: string) {
  return scopedTables.has(table)
}

export function* pilotTargets(validator: GenericValidator, value: unknown) {
  for (const target of targets(validator, value)) if (isPilotScopedTable(target.table)) yield target
}

function pilotMatcher(ctx: ReadCtx, readLimit = PILOT_SCOPE_READ_LIMIT) {
  const documents = new Map<string, Doc<TableNames> | null>()
  return async (targets: Iterable<PilotTarget>) => {
    const seen = new Set<string>()
    const inside = async ({ table, id }: PilotTarget, depth: number): Promise<boolean> => {
      if (!scopedTables.has(table)) return false
      const normalized = ctx.db.normalizeId(table as TableNames, id)
      if (!normalized || seen.has(id)) return false
      if (depth >= 16) return true
      seen.add(id)
      if (!documents.has(id)) {
        if (documents.size >= readLimit) return true
        documents.set(id, await ctx.db.get(normalized))
      }
      const row = documents.get(id)
      if (!row) return table === 'folders' && Boolean(await ctx.db.query('learnPilotFolderTombstones')
        .withIndex('by_folderId', q => q.eq('folderId', normalized as Id<'folders'>)).first())
      if (table === 'folders' && 'pilotSpaceId' in row && row.pilotSpaceId !== undefined) return true
      if (table === 'learningVoids' && 'pilotPack' in row && row.pilotPack !== undefined) return true
      const fields = row as Record<string, unknown>
      for (const [field, validator] of parents.get(table)!) {
        for (const parent of pilotTargets(validator, fields[field])) if (await inside(parent, depth + 1)) return true
      }
      return false
    }
    for (const target of targets) if (await inside(target, 0)) return true
    return false
  }
}

export async function isPilotTarget(ctx: ReadCtx, targets: Iterable<PilotTarget>) {
  return await pilotMatcher(ctx)(targets)
}

export async function assertPilotGenerationAllowed(ctx: ReadCtx, targets: Iterable<PilotTarget>, readLimit?: number) {
  if (await pilotMatcher(ctx, readLimit)(targets)) throw new ConvexError({ code: PILOT_GENERATION_OFF })
}

export async function outsidePilotSpace<T extends { _id: string }>(ctx: ReadCtx, table: TableNames, rows: T[]) {
  if (!scopedTables.has(table)) return rows
  const inside = pilotMatcher(ctx)
  const admitted: T[] = []
  for (const row of rows) if (!await inside([{ table, id: row._id }])) admitted.push(row)
  return admitted
}

export async function ownerHasPilotFolder(ctx: ReadCtx, userId: string) {
  return Boolean(await ctx.db.query('folders').withIndex('by_userId_and_pilotSpaceId', q =>
    q.eq('userId', userId).gt('pilotSpaceId', undefined)).first())
}

export async function ownerHasPilotSpace(ctx: ReadCtx, userId: string) {
  return await ownerHasPilotFolder(ctx, userId) || Boolean(await ctx.db.query('learningVoids').withIndex('by_userId_and_pilotPack', q =>
    q.eq('userId', userId).gt('pilotPack', undefined)).first())
}

export async function readPilotSpace(ctx: ReadCtx, userId: string, voidId: Id<'learningVoids'>) {
  if (!LEARN_MEASUREMENT_CAPABILITIES.responses) return null
  const space = await ctx.db.get(voidId)
  if (space?.userId !== userId || space.pilotPack !== EQUAL_GROUPS_PACK || !space.pilotObjectiveId || space.status === 'archived') return null
  const folder = await ctx.db.get(space.folderId)
  if (folder?.userId !== userId || folder.pilotSpaceId !== space._id || folder.parentId !== undefined) return null
  return { space, folder, objectiveId: space.pilotObjectiveId }
}

export async function pilotSessionSpace(ctx: ReadCtx, session: Pick<Doc<'studySessions'>, 'studyPlanRevisionId' | 'userId' | 'primaryObjectiveId'>) {
  if (!LEARN_MEASUREMENT_CAPABILITIES.responses) return null
  const plan = await ctx.db.get(session.studyPlanRevisionId)
  if (!plan || plan.userId !== session.userId) return null
  const pilot = await readPilotSpace(ctx, session.userId, plan.learningVoidId)
  return pilot?.objectiveId === session.primaryObjectiveId ? pilot.space._id : null
}
