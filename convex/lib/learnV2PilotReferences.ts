import type { GenericValidator } from 'convex/values'
import type { Doc, TableNames } from '../_generated/dataModel'
import schema from '../schema'

export type PilotTarget = { table: string, id: string }

const acceptsPilotTag = (validator: GenericValidator): boolean =>
  validator.kind === 'object' ? 'pilotScoped' in validator.fields
    : validator.kind === 'union' && validator.members.every(acceptsPilotTag)

type PilotTaggedTable = { [Table in TableNames]: 'pilotScoped' extends keyof Doc<Table> ? Table : never }[TableNames]

export function supportsPilotTag(table: TableNames): table is PilotTaggedTable {
  return acceptsPilotTag(schema.tables[table].validator)
}

export const contributionSourceTables = {
  chat: 'messages',
  quiz: 'quizzes',
  flashcards: 'flashcardRoomVersions',
  podcast: 'audioOverviews',
  documents: 'documents',
} as const satisfies Record<string, TableNames>

const stringTargets: Readonly<Record<string, readonly TableNames[]>> = {
  activityId: ['learningThreadActivities'],
  artifactId: ['learningThreadArtifacts', 'audioOverviewAudioArtifacts', 'sessionContentBlocks'],
  assessmentOpportunityId: ['learnAssessmentOpportunities'],
  assignmentId: ['learnMeasurementAssignments'],
  attemptId: ['masteryAttempts', 'quizAttempts'],
  audioEntityId: ['audioOverviews'],
  audioOverviewId: ['audioOverviews'],
  blueprintRevisionId: ['learnBlueprintRevisions'],
  blockId: ['sessionContentBlocks'],
  caseId: ['learnAssessmentCases'],
  conversationId: ['conversations'],
  courseId: ['courses'],
  documentId: ['documents'],
  entityId: ['audioOverviews', 'flashcardRooms', 'quizzes'],
  fileId: ['documents'],
  folderId: ['folders'],
  interjectionId: ['audioOverviewInterjections', 'audioOverviewInterjectionsV2'],
  itemId: ['learnMeasurementItems'],
  jobId: ['learnJobs', 'audioOverviewJobs'],
  learningVoidId: ['learningVoids'],
  lineageId: ['learnArtifactLineages'],
  objectiveId: ['learnObjectives'],
  resourceId: ['documents'],
  roomId: ['flashcardRooms', 'audioOverviewRooms'],
  sceneId: ['audioOverviewScenes'],
  sectionId: ['courseSections'],
  sessionContentId: ['sessionContent'],
  sourceId: ['documents', 'folders', 'learnSourceSnapshots'],
  sourceSnapshotId: ['learnSourceSnapshots'],
  studySessionId: ['studySessions'],
  submissionId: ['learnResponses'],
  taskId: ['tasks'],
  threadId: ['learningThreads'],
  voidId: ['learningVoids'],
}

export function pilotStringTargets(path: string): readonly TableNames[] {
  const name = path.split('.').at(-1) ?? ''
  const field = name.replace(/sJson$|s$/u, '').replace(/^(?:source|prior|parent|replaces|root|supporting|direct)(?=[A-Z])/u, '')
  return stringTargets[name] ?? stringTargets[field.charAt(0).toLowerCase() + field.slice(1)] ?? []
}

type Reference = { path: string, tables: readonly string[], sealedColdAnchor?: true }
type ReferenceTarget = PilotTarget & { requiredId?: true }
export function* scopeFields(validator: GenericValidator, path = ''): Generator<Reference> {
  switch (validator.kind) {
    case 'id': yield { path, tables: [validator.tableName] }; break
    case 'string': {
      const tables = pilotStringTargets(path)
      if (tables.length) yield { path, tables }
      break
    }
    case 'object':
      if (validator.fields.anchorKind && validator.fields.anchorEventId) {
        yield { path: path ? `${path}.anchorEventId` : 'anchorEventId', tables: ['learnResponses'], sealedColdAnchor: true }
      }
      for (const [key, field] of Object.entries(validator.fields))
        yield* scopeFields(field, path ? `${path}.${key}` : key)
      break
    case 'union':
      for (const field of validator.members) yield* scopeFields(field, path)
      break
    case 'array': yield* scopeFields(validator.element, path); break
    case 'record':
      yield* scopeFields(validator.key, `${path}.$key`)
      yield* scopeFields(validator.value, `${path}.$value`)
      break
  }
}

function atPath(value: unknown, parts: string[], index: number): unknown[] {
  if (value == null) return []
  if (Array.isArray(value)) return value.flatMap(member => atPath(member, parts, index))
  if (index === parts.length) return [value]
  if (typeof value !== 'object') return []
  const part = parts[index]!
  if (part === '$key') return Object.keys(value)
  if (part === '$value') return Object.values(value).flatMap(member => atPath(member, parts, index + 1))
  return atPath((value as Record<string, unknown>)[part], parts, index + 1)
}

export function* referenceTargets(fields: Iterable<Reference>, value: unknown): Generator<ReferenceTarget> {
  const seen = new Set<string>()
  for (const { path, tables, sealedColdAnchor } of fields) {
    const parts = path ? path.split('.') : []
    const values = sealedColdAnchor ? atPath(value, parts.slice(0, -1), 0).flatMap(parent =>
      parent && typeof parent === 'object' && 'anchorKind' in parent && parent.anchorKind === 'sealed_cold' && 'anchorEventId' in parent
        ? [parent.anchorEventId] : []) : atPath(value, parts, 0)
    for (const field of values) {
      if (typeof field !== 'string') continue
      let ids = [field]
      if (path.endsWith('IdsJson')) {
        try {
          const parsed: unknown = JSON.parse(field)
          if (!Array.isArray(parsed)) continue
          ids = parsed.filter((id): id is string => typeof id === 'string')
        }
        catch { continue }
      }
      for (const table of tables) {
        for (const id of ids) {
          const key = `${table}:${id}:${sealedColdAnchor ?? false}`
          if (seen.has(key)) continue
          seen.add(key)
          yield sealedColdAnchor ? { table, id, requiredId: true } : { table, id }
        }
      }
    }
  }
}

const excludedFields = (table: string, path: string) =>
  table === 'users' && (path === 'pilotLearningVoidId' || path.startsWith('activeTodayAdmissions.'))
  || table === 'learnMeasurementSourceWatermarks' && path === 'todayLedgerId'
  || table === 'folders' && path.startsWith('referenceScope.')
  || table === 'searchQuotaBuckets' && path !== 'learningVoidId'

const taskResultFields: Reference[] = [
  { path: 'result.documentId', tables: ['documents'] },
  { path: 'result.courseId', tables: ['courses'] },
  { path: 'result.sectionId', tables: ['courseSections'] },
  { path: 'result.quizId', tables: ['quizzes'] },
  { path: 'result.roomId', tables: ['flashcardRooms', 'audioOverviewRooms'] },
  { path: 'result.versionId', tables: ['flashcardRoomVersions'] },
  { path: 'result.overviewId', tables: ['audioOverviews'] },
  { path: 'result.episodeId', tables: ['audioOverviewEpisodes'] },
  { path: 'result.finalArtifactId', tables: ['audioOverviewAudioArtifacts'] },
]

let cachedPilotScopeFields: Map<string, Reference[]> | undefined
export function getPilotScopeFields(): Map<string, Reference[]> {
  if (cachedPilotScopeFields) return cachedPilotScopeFields
  cachedPilotScopeFields = new Map(Object.entries(schema.tables).map(([table, definition]) =>
    [table, [...scopeFields(definition.validator), ...(table === 'tasks' ? taskResultFields : [])]
      .filter(({ path }) => !excludedFields(table, path))]))
  return cachedPilotScopeFields
}

let cachedScopedTables: Set<string> | undefined
function getScopedTables(): Set<string> {
  if (cachedScopedTables) return cachedScopedTables
  const tables = new Set(['folders', 'learningVoids'])
  let found = true
  while (found) {
    found = false
    for (const [table, fields] of getPilotScopeFields()) {
      if (tables.has(table) || !fields.some(({ tables: refs }) => refs.some(target => tables.has(target)))) continue
      tables.add(table)
      found = true
    }
  }
  cachedScopedTables = tables
  return cachedScopedTables
}

export function isPilotScopedTable(table: string) {
  return getScopedTables().has(table)
}

export function* pilotTargets(validator: GenericValidator, value: unknown) {
  for (const { table, id } of referenceTargets(scopeFields(validator), value)) {
    if (isPilotScopedTable(table)) yield { table, id }
  }
}

const pendingTargets: Record<string, TableNames> = {
  'audio-artifact': 'audioOverviewAudioArtifacts',
  'audio-interjection': 'audioOverviewInterjectionsV2',
  'audio-interjection-turn': 'audioOverviewInterjections',
  'audio-job-turn': 'audioOverviewJobTurns',
  'audio-upload': 'audioOverviewUploadClaims',
}

export function contributionSourceReference(row: unknown): PilotTarget | null {
  if (!row || typeof row !== 'object' || !('sourceIdentity' in row) || typeof row.sourceIdentity !== 'string'
    || !('sourceFeature' in row) || typeof row.sourceFeature !== 'string' || !Object.hasOwn(contributionSourceTables, row.sourceFeature)) return null
  return { table: contributionSourceTables[row.sourceFeature as keyof typeof contributionSourceTables], id: row.sourceIdentity }
}

export function pendingCleanupReference(row: unknown): PilotTarget | null {
  if (!row || typeof row !== 'object' || !('documentId' in row) || typeof row.documentId !== 'string') return null
  const colon = row.documentId.indexOf(':')
  if (colon === -1) return null
  const prefix = row.documentId.slice(0, colon)
  return Object.hasOwn(pendingTargets, prefix) ? { table: pendingTargets[prefix]!, id: row.documentId.slice(colon + 1) } : null
}

export function* retirementReferences(table: string, row: unknown) {
  yield* referenceTargets(getPilotScopeFields().get(table) ?? [], row)
  if (table === 'learningThreadContributions') {
    const source = contributionSourceReference(row)
    if (source) yield source
  }
  if (table === 'pendingCleanup') {
    const target = pendingCleanupReference(row)
    if (target) yield target
  }
}
