import { v } from 'convex/values'
import { mutation, type MutationCtx } from './lib/pilotSpaceFunctions'
import type { Doc, Id } from './_generated/dataModel'
import { requireLearnV2RootAccess, type LearnV2RootAccess } from './lib/learnV2TeachingRootAccess'
import { hasStoredPilotScope } from './lib/learnV2PilotBoundary'
import { LEGACY_TEACHING_REGISTRATION, resolveExistingTeaching, resolveRootTeaching, toStoredLearnTeachingExecutionRef, type LearnTeachingRegistrationMode } from './lib/learnV2TeachingExecution'
import { getLiveFolder } from './lib/folderAncestry'
import { isLearnM3BillingEnabled } from '../shared/learn-m3-billing-capabilities'
import { assertSubjectEnrollmentQuotaInTx } from './learnM3Billing'

const MAX_IDEMPOTENCY_KEY_LENGTH = 128
const MAX_LEGACY_SOURCE_ROWS = 100
const MAX_TITLE_LENGTH = 200

type LegacySourcePolicy = NonNullable<Doc<'learningVoids'>['legacySourcePolicy']>

function requestFingerprint(args: { legacyCourseId: Id<'courses'>, idempotencyKey: string }) {
  return JSON.stringify({ command: 'upgradeLegacyCourse.v1', legacyCourseId: args.legacyCourseId, idempotencyKey: args.idempotencyKey })
}

function assertIdempotencyKey(value: string) {
  if (value.trim().length === 0) throw new Error('Idempotency key must not be blank')
  if (value.length > MAX_IDEMPOTENCY_KEY_LENGTH) throw new Error(`Idempotency key must not exceed ${MAX_IDEMPOTENCY_KEY_LENGTH} characters`)
}

function outcome(learningVoidId: Id<'learningVoids'>) {
  return { _id: learningVoidId, status: 'draft' as const, revision: 1 }
}

function sourcePolicy(course: Doc<'courses'>): LegacySourcePolicy {
  if (course.sourceType === 'web-only') return 'web_only'
  return course.webSearchEnabled ? 'folder_plus_web' : 'folder_only'
}

async function replayOrReject(
  ctx: MutationCtx,
  userId: string,
  args: { legacyCourseId: Id<'courses'>, idempotencyKey: string },
  registration: LearnTeachingRegistrationMode,
) {
  const existingForKey = await ctx.db.query('learningVoids')
    .withIndex('by_userId_and_legacyUpgradeIdempotencyKey', q => q.eq('userId', userId).eq('legacyUpgradeIdempotencyKey', args.idempotencyKey))
    .unique()
  if (!existingForKey) return null
  const replayDecision = resolveExistingTeaching({
    rawRefs: [existingForKey.teachingExecutionRef],
    registration,
    pilotAllows: !hasStoredPilotScope(existingForKey),
  })
  if (registration.kind === 'legacy' ? replayDecision.kind !== 'dev' : replayDecision.kind !== 'treatment') {
    return { unavailable: true as const }
  }
  if (existingForKey.legacyUpgradeRequestFingerprint !== requestFingerprint(args)) {
    throw new Error('Idempotency key was already used for a different request')
  }
  if (existingForKey.legacyCourseId !== args.legacyCourseId) {
    throw new Error('Idempotency key was already used for a different request')
  }
  if (registration.kind === 'versioned') {
    const folder = await getLiveFolder(ctx, userId, existingForKey.folderId)
    if (!folder || hasStoredPilotScope(folder)) return { unavailable: true as const }
  }
  return { unavailable: false as const, learningVoid: existingForKey, result: outcome(existingForKey._id) }
}

export async function upgradeLegacyCourseInTx(
  ctx: MutationCtx,
  args: { legacyCourseId: Id<'courses'>, idempotencyKey: string },
  access: LearnV2RootAccess,
  registration: LearnTeachingRegistrationMode,
) {
  assertIdempotencyKey(args.idempotencyKey)
  const userId = access.userId
  const replay = await replayOrReject(ctx, userId, args, registration)
  if (replay) {
    if (replay.unavailable) {
      if (registration.kind === 'legacy') throw new Error('Legacy course upgrade is unavailable')
      return null
    }
    return replay.result
  }

  const decision = resolveRootTeaching({
    operation: 'upgrade_legacy_course',
    owner: access.owner,
    registration,
  })
  if (registration.kind === 'legacy') {
    if (decision.kind !== 'dev') throw new Error('Legacy course upgrade is unavailable')
  }
  else if (decision.kind !== 'treatment') {
    return null
  }

  const course = await ctx.db.get(args.legacyCourseId)
  if (!course || course.userId !== userId) throw new Error('Legacy course not found')
  const folder = await getLiveFolder(ctx, userId, course.folderId)
  if (!folder) throw new Error('Legacy course folder not found')
  if (registration.kind === 'versioned' && (hasStoredPilotScope(course) || hasStoredPilotScope(folder))) return null
  const title = course.title.trim()
  if (title.length === 0 || title.length > MAX_TITLE_LENGTH) throw new Error('Legacy course title is invalid')

  const alreadyUpgraded = await ctx.db.query('learningVoids')
    .withIndex('by_userId_and_legacyCourseId', q => q.eq('userId', userId).eq('legacyCourseId', course._id))
    .unique()
  if (alreadyUpgraded) throw new Error('Legacy course has already been upgraded')

  const legacySources = await ctx.db.query('courseSourceDocs')
    .withIndex('by_courseId', q => q.eq('courseId', course._id))
    .take(MAX_LEGACY_SOURCE_ROWS + 1)
  if (legacySources.length > MAX_LEGACY_SOURCE_ROWS) throw new Error('Legacy course has too many source rows')

  const selectedDocuments: Array<Doc<'documents'>> = []
  const seenDocumentIds = new Set<string>()
  for (const source of legacySources) {
    if (source.userId !== userId || !source.documentId) throw new Error('Document not found')
    const document = await ctx.db.get(source.documentId)
    if (!document || document.userId !== userId) throw new Error('Document not found')
    const documentFolder = await getLiveFolder(ctx, userId, document.folderId)
    if (!documentFolder) throw new Error('Document folder not found')
    if (!seenDocumentIds.has(String(document._id))) {
      seenDocumentIds.add(String(document._id))
      selectedDocuments.push(document)
    }
  }

  if (isLearnM3BillingEnabled()) {
    await assertSubjectEnrollmentQuotaInTx(ctx, userId, {
      owner: access.owner,
      creatingNewSubject: true,
    })
  }

  const teachingExecutionRef = decision.kind === 'treatment' ? toStoredLearnTeachingExecutionRef(decision.ref) : undefined
  const now = Date.now()
  const learningVoidId = await ctx.db.insert('learningVoids', {
    userId,
    folderId: course.folderId,
    title,
    status: 'draft',
    revision: 1,
    lastIdempotencyKey: args.idempotencyKey,
    legacyCourseId: course._id,
    legacyUpgradeIdempotencyKey: args.idempotencyKey,
    legacyUpgradeRequestFingerprint: requestFingerprint(args),
    legacySourcePolicy: sourcePolicy(course),
    ...(teachingExecutionRef ? { teachingExecutionRef } : {}),
    createdAt: now,
    updatedAt: now,
  })
  for (const document of selectedDocuments) {
    await ctx.db.insert('learnSourceIdentities', {
      userId,
      learningVoidId,
      origin: 'folder_document',
      externalKey: `document:${document._id}`,
      folderDocumentId: document._id,
      title: document.filename,
    })
  }
  return outcome(learningVoidId)
}

export const upgradeLegacyCourse = mutation({
  args: { legacyCourseId: v.id('courses'), idempotencyKey: v.string() },
  handler: async (ctx, args) => {
    assertIdempotencyKey(args.idempotencyKey)
    const access = await requireLearnV2RootAccess(ctx)
    return (await upgradeLegacyCourseInTx(ctx, args, access, LEGACY_TEACHING_REGISTRATION))!
  },
})
