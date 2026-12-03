import { v, type Infer } from 'convex/values'
import { z } from 'zod'
import { learnIdSchema, learnResponseIdempotencyKeySchema } from '../../shared/learn-v2-responses'
import { MESSAGE_PROVENANCE_VERSION, LEGACY_MESSAGE_PROVENANCE_VERSION } from '../../shared/learn-v2-message-provenance'
import { PILOT_GENERATION_OFF } from '../../shared/learn-v2-pilot-space'

export const messageScopeReference = v.union(
  v.object({ kind: v.literal('document'), id: v.id('documents') }),
  v.object({ kind: v.literal('folder'), id: v.id('folders') }),
)
const messageScope = v.union(v.literal('known'), v.literal('unknown'), v.literal('independent'))
export const messageProvenanceFields = { version: v.literal(MESSAGE_PROVENANCE_VERSION), scope: messageScope, references: v.union(v.null(), v.array(messageScopeReference)), signature: v.string() }
export const messageHelpScope = { version: v.union(v.literal('learn-v2.message-provenance.v1'), v.literal(LEGACY_MESSAGE_PROVENANCE_VERSION), v.literal(MESSAGE_PROVENANCE_VERSION)),
  scope: v.optional(messageScope), references: v.optional(v.union(v.null(), v.array(messageScopeReference))), signature: v.optional(v.string()) }

export const LEARN_HELP_ADMISSION_VERSION = 'learn-v2.help-admission.v1' as const
export const LEARN_HELP_LIMITS = { openOpportunities: 8, references: 64, sources: 64, folderDepth: 8 } as const
export const LEARN_HELP_OPEN_PHASES = ['preparing', 'ready', 'test_open'] as const
export const teachingSource = v.object({ documentId: v.id('documents'), folderId: v.id('folders'), filename: v.string(),
  contentHash: v.optional(v.string()), sourceRevision: v.optional(v.string()), r2Key: v.optional(v.string()) })
const kind = v.union(v.literal('chat'), v.literal('search'), v.literal('source'), v.literal('audio'), v.literal('replay'))
export const helpReference = v.union(
  v.object({ kind: v.literal('conversation'), id: v.id('conversations') }),
  v.object({ kind: v.literal('course'), id: v.id('courses') }),
  v.object({ kind: v.literal('folder'), id: v.id('folders') }),
  v.object({ kind: v.literal('document'), id: v.id('documents') }),
  v.object({ kind: v.literal('source_snapshot'), id: v.id('learnSourceSnapshots') }),
  v.object({ kind: v.literal('learning_void'), id: v.id('learningVoids') }),
  v.object({ kind: v.literal('thread'), id: v.id('learningThreads') }),
  v.object({ kind: v.literal('audio_overview'), id: v.id('audioOverviews') }),
  v.object({ kind: v.literal('audio_job'), id: v.id('audioOverviewJobs') }),
)
const referenceSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('conversation'), id: learnIdSchema<'conversations'>() }),
  z.strictObject({ kind: z.literal('course'), id: learnIdSchema<'courses'>() }),
  z.strictObject({ kind: z.literal('folder'), id: learnIdSchema<'folders'>() }),
  z.strictObject({ kind: z.literal('document'), id: learnIdSchema<'documents'>() }),
  z.strictObject({ kind: z.literal('source_snapshot'), id: learnIdSchema<'learnSourceSnapshots'>() }),
  z.strictObject({ kind: z.literal('learning_void'), id: learnIdSchema<'learningVoids'>() }),
  z.strictObject({ kind: z.literal('thread'), id: learnIdSchema<'learningThreads'>() }),
  z.strictObject({ kind: z.literal('audio_overview'), id: learnIdSchema<'audioOverviews'>() }),
  z.strictObject({ kind: z.literal('audio_job'), id: learnIdSchema<'audioOverviewJobs'>() }),
])
export const admitHelpArgs = {
  version: v.literal(LEARN_HELP_ADMISSION_VERSION), kind, idempotencyKey: v.string(),
  scope: v.union(v.null(), v.object({ references: v.array(helpReference) })),
  ordinaryOnly: v.optional(v.boolean()),
}
export const admitHelpSchema = z.strictObject({
  version: z.literal(LEARN_HELP_ADMISSION_VERSION), kind: z.enum(['chat', 'search', 'source', 'audio', 'replay']),
  idempotencyKey: learnResponseIdempotencyKeySchema,
  scope: z.strictObject({ references: z.array(referenceSchema).min(1).max(LEARN_HELP_LIMITS.references) }).nullable(),
  ordinaryOnly: z.boolean().optional(),
})
export const helpAdmissionValidator = v.union(
  v.object({ version: v.literal(LEARN_HELP_ADMISSION_VERSION), status: v.literal('ordinary') }),
  v.object({ version: v.literal(LEARN_HELP_ADMISSION_VERSION), status: v.literal('authorized'), authorizations: v.array(v.object({
    assessmentOpportunityId: v.id('learnAssessmentOpportunities'), authorizationId: v.id('learnAssessmentExposures'),
  })) }),
  v.object({ version: v.literal(LEARN_HELP_ADMISSION_VERSION), status: v.literal('denied'),
    reasonCode: v.union(v.literal('test_open'), v.literal('disclosure_unknown'), v.literal('unavailable')) }),
)
export const scopedHelpAdmissionValidator = v.union(...helpAdmissionValidator.members, v.object({
  version: v.literal(LEARN_HELP_ADMISSION_VERSION), status: v.literal('denied'), reasonCode: v.literal(PILOT_GENERATION_OFF),
}))
export type LearnHelpAdmission = Infer<typeof helpAdmissionValidator>
export type ScopedHelpAdmission = Infer<typeof scopedHelpAdmissionValidator>
export type LearnHelpRequest = z.infer<typeof admitHelpSchema>
export type LearnHelpReference = Infer<typeof helpReference>

// Existing route keys may contain colons or be shorter than the new command
// format. Preserve their identity without storing the original key or payload.
export async function helpAdmissionKey(namespace: string, key: string) {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify([LEARN_HELP_ADMISSION_VERSION, namespace, key]))))
  return `help_${[...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('')}`
}
