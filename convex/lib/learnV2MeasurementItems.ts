import { getLearnSession } from './learnV2SessionStates'
import { getLiveFolder } from './folderAncestry'
import { invalidateTodayAuthority } from './learnV2TodayAdmission'
import { appendTodayDependencyEvent } from './learnV2TodayWindow'
import { measurementSupportPins, readMeasurementClaims, readMeasurementSupports } from './learnV2MeasurementEvidenceReads'
import { measurementLearnerResponse } from './learnV2MeasurementItemContract'
import { LearnInputValidationError } from '../../shared/learn-v2-errors'
import { LEARN_V2_ASSESSMENT_V2_VERSION } from '../../shared/learn-v2-blueprint'
import { HAS_PHASE_E_CAPABILITIES, LEARN_PHASE_E_CAPABILITIES } from '../../shared/learn-phase-e-capabilities'
import { LEARN_MEASUREMENT_ITEM_LIMITS as itemLimits, assertMeasurementEvidenceRows, MeasurementItemBoundsError } from '../../shared/learn-v2-measurement-item-limits'
import { assertMeasurementScoringContract } from '../../server/utils/learn-v2-measurement-item-contract'
import { ConvexError, getDocumentSize } from 'convex/values'
import { z } from 'zod'
import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import { hasLearnV2Access } from './learnV2Access'
import { requireActiveBlueprint } from './learnV2BlueprintAuthority'
import { advancePublicationCatalog, createArtifactLineageReadContext, normalizedInstructionalCaseFingerprints, publicationCatalog, readPublishedSeparationTeaching } from './learnV2ArtifactLineage'
import { learnCasePromptsMatch } from '../../shared/learn-v2-case-prompt'
import { LEARN_ARTIFACT_CASE_IDENTITY_VERSION } from '../../shared/learn-v2-artifact-lineage'
import {
  LEARN_DELIVERED_OPTIONS_MIN, LEARN_V2_MEASUREMENT_VERSION, hasServerIssuedDeliveredOptionIds,
  issueServerDeliveredOptions, learnDeliveredOptionsSchema,
  learnMeasurementEquivalenceSchema, learnMeasurementResponseSpecSchema,
  learnPrivateScoringPayloadSchema, learnScorerBindingSchema, learnMeasurementSupportSchema,
  learnMeasurementFamilyManifestSchema, learnMeasurementPublicationCandidateSchema,
  measurementPromptDigestPayload,
  type LearnMeasurementItemPins,
} from '../../shared/learn-v2-measurement'
import { detectMeasurementDeliveredOptionsLeak } from '../../shared/learn-v2-rubric-echo-guard'
import { learnTextSchema, learnVersionSchema, parseLearnContract, learnSerializedBytes } from '../../shared/learn-v2-responses'
import { LEARN_MEASUREMENT_CAPABILITIES, LEARN_MEASUREMENT_STORAGE_VERSION } from '../../shared/learn-v2-measurement-storage-manifest'
import { requireLearnActiveWorkPlan } from './learnV2FixedChecks'
import { EQUAL_GROUPS_LOSS_RENDERER, EQUAL_GROUPS_RENDERER, equalGroupsTeachingSolution, isEqualGroupsRenderer, renderEqualGroupsCheck } from './learnV2EqualGroupsPack'
import { compareLearnSeparation, isPackTeaching, SEPARATION_VERIFICATION_INCOMPLETE, type SeparationComparison, type SeparationDecision, type SeparationTeaching } from './learnV2SeparationPolicy'
import { hasRevokedPilotEvidence, readSeparationChecks, readSeparationSource, readStagedSeparationChecks, writeSeparationProofs } from './learnV2SeparationEvidence'
import { hasStoredPilotScope, pilotSessionSpace, readPilotSpace, withPilotMembership } from './learnV2PilotBoundary'
import { getFrozenLearnMeasurementProtocol } from './learnV2MeasurementAssignment'
import { isDownstreamPublicSourceWithdrawn } from './learnPhaseGDownstreamAuthority'
import {
  compareKeyedMeasurementFamily,
  generateKeyedMeasurementFamily,
  KEYED_MEASUREMENT_GENERATOR_VERSION,
  LEGACY_FACTUAL_GENERATOR_VERSION,
  runKeyedMeasurementHarness,
  verifyKeyedFamilyEquivalence,
  verifyKeyedSourceKey,
  type KeyedMeasurementGenerationContext,
  type VerifiedKeyedSourceExcerpt,
} from './learnV2KeyedMeasurementAdapter'
import { HAS_PHASE_G_CAPABILITIES } from '../../shared/learn-phase-g-capabilities'

export const MEASUREMENT_PUBLICATION_VERSION = 'learn-v2.measurement-publication.v1'
export const PHASE_D_INSTRUCTIONAL_CASE_VALIDATION_PROMPT_VERSION = 'learn-v2.phase-d-instructional-case-validation.v1' as const
export const MEASUREMENT_NOVELTY_VERSION = 'learn-v2.measurement-novelty.v1'
export const MEASUREMENT_HARNESS_VERSION = 'learn-v2.measurement-harness.v1'
export const MEASUREMENT_JOB_TYPE = 'measurement_family_generation'
const MAX_CORPUS = 256
const MAX_KEYED_EXCERPTS_PER_SOURCE = 32
const MAX_BYTES = itemLimits.generationBytes
const STAGED_ITEM_BYTES = 32 * 1024
const STAGED_SCORING_SPEC_BYTES = 64 * 1024
const LEASE_MS = 5 * 60_000
type ReadCtx = Pick<QueryCtx, 'db'>
type Capability = Pick<Doc<'learnMeasurementFamilies'>, 'learningVoidId' | 'blueprintRevisionId' | 'objectiveId' | 'blueprintRecordRevision' | 'assessmentContractVersion' | 'assessmentContractDigest' | 'depth'>
type Support = z.infer<typeof learnMeasurementSupportSchema>
type Case = Doc<'learnAssessmentCases'>
const claimSchema = z.strictObject({ order: z.number().int().min(0).max(itemLimits.claims - 1), part: z.enum(['stimulus', 'key', 'rubric', 'solution']),
  claim: learnTextSchema(1000), revision: z.number().int().min(1), supports: z.array(learnMeasurementSupportSchema).min(1).max(itemLimits.supportsPerClaim) })
const memberSchema = z.strictObject({ formLabel: z.enum(['A', 'B', 'C', 'D', 'E', 'F']), reserve: z.boolean(),
  prompt: learnTextSchema(), declaredStimulus: learnTextSchema().nullable(), responseSpec: learnMeasurementResponseSpecSchema,
  deliveredOptions: learnDeliveredOptionsSchema.optional(),
  privateScoring: learnPrivateScoringPayloadSchema, referenceSolution: learnTextSchema(), derivation: learnTextSchema(),
  scoringBinding: learnScorerBindingSchema, claims: z.array(claimSchema).min(1).max(itemLimits.claims) })
  .superRefine((value, ctx) => {
    if (value.deliveredOptions !== undefined) {
      if (value.responseSpec.kind !== 'keyed' || value.privateScoring.kind !== 'keyed') {
        ctx.addIssue({ code: 'custom', message: 'deliveredOptions is only allowed for keyed items' })
        return
      }
      const optionIds = new Set(value.deliveredOptions.map(option => option.optionId))
      if (
        value.deliveredOptions.length < Math.max(LEARN_DELIVERED_OPTIONS_MIN, value.responseSpec.maxSelections)
        || value.privateScoring.acceptedSets.some(set => set.some(key => !optionIds.has(key)))
      ) {
        ctx.addIssue({ code: 'custom', message: 'Inconsistent keyed deliveredOptions and acceptedSets' })
      }
    }
  })
const generationSchema = z.strictObject({ generatorVersion: learnVersionSchema, members: z.array(memberSchema).min(2).max(itemLimits.forms) })
type Member = z.infer<typeof memberSchema>
type Decision = SeparationDecision
export type MeasurementHarnessArtifact = {
  version: string, evidenceStatus: 'offline_contract_only' | 'live_validated', artifactDigest: string,
  itemDigest: string, scoringDigest: string, sourceKeyDigest: string,
  checks: { sourceKeyProof: boolean, wrong: boolean, partial: boolean, injection: boolean, scorer: boolean },
}
type ValidationInput = {
  family: Doc<'learnMeasurementFamilies'>
  objective: Doc<'learnObjectives'>
  generatorVersion: string
  member: Member
  itemDigest: string
  scoringDigest: string
  sourceKeyDigest: string
  excerpts?: Doc<'learnSourceExcerpts'>[]
  sources?: Doc<'learnSourceSnapshots'>[]
}

// Adapters are code-owned. Missing validation never admits inventory.
export const measurementItemAdapters: {
  version: string
  generate: (input: {
    job: Doc<'learnJobs'>
    family: Doc<'learnMeasurementFamilies'>
    sources: Doc<'learnSourceSnapshots'>[]
    keyedContext?: KeyedMeasurementGenerationContext
  }) => Promise<unknown>
  sourceKey: (input: ValidationInput) => Promise<Decision & { coveredParts: Member['claims'][number]['part'][] }>
  harness: (input: ValidationInput) => Promise<MeasurementHarnessArtifact | null>
  compare: (input: { purpose: 'measurement' | 'instructional', content: object, corpus: Case[], sources: Doc<'learnSourceExcerpts'>[], corpusDigest: string,
    separation?: SeparationComparison }) => Promise<Decision>
  equivalence: (input: {
    family: Doc<'learnMeasurementFamilies'>
    members: Member[]
    excerpts?: Doc<'learnSourceExcerpts'>[]
    sources?: Doc<'learnSourceSnapshots'>[]
  }) => Promise<Decision>
} = {
  version: MEASUREMENT_PUBLICATION_VERSION,
  async generate(input) {
    if (input.family.pilotSpaceId !== undefined || input.family.equivalenceDescriptor.responseModality !== 'keyed') {
      return null
    }
    return await generateKeyedMeasurementFamily({
      family: input.family,
      sources: input.sources,
      keyedContext: input.keyedContext,
    })
  },
  async sourceKey(input) {
    if (input.member.responseSpec.kind !== 'keyed' || input.member.privateScoring.kind !== 'keyed') {
      return { decision: 'unknown', coverage: 'unknown', coveredParts: [] }
    }
    return await verifyKeyedSourceKey(input)
  },
  async harness(input) {
    if (input.member.responseSpec.kind !== 'keyed' || input.member.privateScoring.kind !== 'keyed') {
      return null
    }
    return await runKeyedMeasurementHarness(input)
  },
  async compare(input) {
    if (input.separation !== undefined) {
      return compareLearnSeparation(input.separation)
    }
    const keyedDecision = await compareKeyedMeasurementFamily({
      purpose: input.purpose,
      content: input.content,
      sources: input.sources,
    })
    return keyedDecision ?? compareLearnSeparation(input.separation)
  },
  async equivalence(input) {
    if (input.family.equivalenceDescriptor.responseModality !== 'keyed') {
      return { decision: 'unknown', coverage: 'unknown' }
    }
    return await verifyKeyedFamilyEquivalence(input)
  },
}

export function measurementCanonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(measurementCanonical).join(',')}]`
  if (value !== null && typeof value === 'object') {
    const row = value as Record<string, unknown>
    return `{${Object.keys(row).sort().map(key => `${JSON.stringify(key)}:${measurementCanonical(row[key])}`).join(',')}}`
  }
  return JSON.stringify(value)
}
export async function measurementDigest(value: unknown) {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(measurementCanonical(value))))
  return `sha256:${[...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('')}`
}
export class MeasurementValidationError extends Error {}
function fail(reason: string): never { throw new MeasurementValidationError(reason) }
function capability(row: Capability): Capability {
  return { learningVoidId: row.learningVoidId, blueprintRevisionId: row.blueprintRevisionId, objectiveId: row.objectiveId,
    blueprintRecordRevision: row.blueprintRecordRevision, assessmentContractVersion: row.assessmentContractVersion,
    assessmentContractDigest: row.assessmentContractDigest, depth: row.depth }
}
function base(userId: string, scope: Capability) {
  return { userId, storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION, ...capability(scope), evidenceStatus: 'available' as const, createdAt: Date.now() }
}
export async function requireMeasurementCapability(ctx: ReadCtx, userId: string) {
  const rows = await ctx.db.query('learnAssessmentCatalogs').withIndex('by_userId', q => q.eq('userId', userId)).take(2)
  if (rows.length !== 1 || rows[0]!.measurementCapability?.enabled !== true) fail('measurement_disabled')
  const catalog = rows[0]!
  if (!Number.isSafeInteger(catalog.catalogRevision) || catalog.catalogRevision < 0 || catalog.historyCompleteness !== 'prospective_complete'
    || ![catalog.instrumentationEpoch, catalog.historyBasisVersion, catalog.historyCoverageWatermark].every(value => learnVersionSchema.safeParse(value).success)) fail('unknown_history')
  return catalog
}
export async function requireMeasurementScope(ctx: QueryCtx | MutationCtx, userId: string, scope: Capability) {
  if (!await hasLearnV2Access(ctx, userId)) fail('access_revoked')
  const [learningVoid, blueprint, objective] = await Promise.all([
    ctx.db.get(scope.learningVoidId), ctx.db.get(scope.blueprintRevisionId), ctx.db.get(scope.objectiveId),
  ])
  if (!learningVoid || !blueprint || !objective || learningVoid.userId !== userId || blueprint.userId !== userId || objective.userId !== userId
    || blueprint.learningVoidId !== learningVoid._id || objective.blueprintRevisionId !== blueprint._id || blueprint.recordRevision !== scope.blueprintRecordRevision
    || objective.depth !== scope.depth || !objective.assessmentContract || typeof objective.assessmentContract === 'string'
    || objective.assessmentContract.version !== scope.assessmentContractVersion || await measurementDigest(objective.assessmentContract) !== scope.assessmentContractDigest) fail('pins_mismatch')
  const folder = await getLiveFolder(ctx, userId, learningVoid.folderId)
  if (!folder) fail('evidence_unavailable')
  await requireActiveBlueprint(ctx, userId, learningVoid, blueprint._id)
  return learningVoid
}
export async function sessionMeasurementScope(ctx: QueryCtx | MutationCtx, userId: string, session: Doc<'studySessions'>) {
  const plan = await ctx.db.get(session.studyPlanRevisionId)
  const objective = await ctx.db.get(session.primaryObjectiveId)
  const blueprint = plan?.blueprintRevisionId && await ctx.db.get(plan.blueprintRevisionId)
  const root = plan && await ctx.db.get(plan.studyPlanId)
  if (!plan || plan.userId !== userId || plan.status !== 'accepted' || !root || root.userId !== userId || root.activeRevisionId !== plan._id
    || !blueprint || blueprint.recordRevision !== plan.blueprintRecordRevision || !objective?.assessmentContract
    || typeof objective.assessmentContract === 'string' || !objective.depth) fail('pins_mismatch')
  const scope: Capability = { learningVoidId: plan.learningVoidId, blueprintRevisionId: blueprint._id, objectiveId: objective._id,
    blueprintRecordRevision: blueprint.recordRevision, assessmentContractVersion: objective.assessmentContract.version,
    assessmentContractDigest: await measurementDigest(objective.assessmentContract), depth: objective.depth }
  const learningVoid = await requireMeasurementScope(ctx, userId, scope)
  await requireLearnActiveWorkPlan(ctx, userId, plan)
  return { scope, plan, learningVoid }
}
async function liveSupport(
  ctx: ReadCtx,
  userId: string,
  scope: Capability,
  pin: Support,
  links: Doc<'learnObjectiveSources'>[] | null = null,
  options?: { forceCanonicalCheck?: boolean, learningVoid?: Pick<Doc<'learningVoids'>, 'phaseGDownstreamAuditPending'> | null },
) {
  const [source, excerpt] = await Promise.all([ctx.db.get(pin.sourceSnapshotId), ctx.db.get(pin.sourceExcerptId)])
  if (!source || !excerpt || source.userId !== userId || excerpt.userId !== userId || source.learningVoidId !== scope.learningVoidId
    || excerpt.sourceSnapshotId !== source._id || source.status !== 'user_accepted' || source.effectiveStatus !== 'user_accepted'
    || source.evidencePurgedAt !== undefined || excerpt.evidencePurgedAt !== undefined || source.conflictStatus !== 'clear'
    || source.rightsStatus !== 'permitted' || excerpt.rightsStatus !== 'permitted' || !excerpt.excerpt?.trim()
    || source.revision !== pin.sourceSnapshotRevision || (source.recordRevision ?? 1) !== pin.sourceRecordRevision
    || source.contentHash !== pin.sourceContentHash || source.sourceRevision !== pin.sourceRevision
    || await measurementDigest(excerpt.excerpt) !== pin.excerptDigest || await measurementDigest(excerpt.locator) !== pin.locatorDigest) fail('evidence_unavailable')
  const identity = await ctx.db.get(source.sourceIdentityId)
  const latest = await ctx.db.query('learnSourceSnapshots').withIndex('by_userId_and_sourceIdentityId_and_revision', q => q.eq('userId', userId).eq('sourceIdentityId', source.sourceIdentityId)).order('desc').first()
  const matching = links?.filter(link => link.sourceSnapshotId === source._id)
  if (matching && matching.length > 1) throw new Error('Duplicate measurement source link')
  const link = matching ? matching[0] ?? null : await ctx.db.query('learnObjectiveSources').withIndex('by_userId_and_objectiveId_and_sourceSnapshotId', q => q.eq('userId', userId).eq('objectiveId', scope.objectiveId).eq('sourceSnapshotId', source._id)).unique()
  if (!identity || identity.userId !== userId || identity.learningVoidId !== scope.learningVoidId || identity.tombstonedAt !== undefined
    || latest?._id !== source._id || !link || link.coverage === 'gap') fail('evidence_unavailable')
  if (identity.origin === 'folder_document') {
    const document = identity.folderDocumentId && await ctx.db.get(identity.folderDocumentId)
    if (!document || document.userId !== userId || document.status !== 'success' || document.contentHash !== source.contentHash
      || document.sourceRevision !== source.sourceRevision) fail('evidence_unavailable')
  }
  if (await isDownstreamPublicSourceWithdrawn(ctx, source, identity, options)) fail('evidence_unavailable')
  const { supportDigest: _digest, ...fields } = pin
  if (await measurementDigest(fields) !== pin.supportDigest) fail('support_pins_mismatch')
  return { source, excerpt }
}
export async function computeMeasurementCorpusDigest(
  catalog: Pick<Doc<'learnAssessmentCatalogs'>, 'catalogRevision' | 'instrumentationEpoch' | 'historyBasisVersion' | 'historyCoverageWatermark'>,
  cases: ReadonlyArray<Pick<Doc<'learnAssessmentCases'>, '_id' | 'scenarioFingerprint' | 'solutionFingerprint' | 'identityPolicyVersion' | 'usageClass' | 'reservedAt'>>,
): Promise<string> {
  return await measurementDigest({
    revision: catalog.catalogRevision,
    instrumentationEpoch: catalog.instrumentationEpoch,
    historyBasisVersion: catalog.historyBasisVersion,
    watermark: catalog.historyCoverageWatermark,
    cases: cases
      .map(row => ({
        id: row._id,
        scenario: row.scenarioFingerprint,
        solution: row.solutionFingerprint,
        policy: row.identityPolicyVersion,
        usage: row.usageClass,
        reservedAt: row.reservedAt ?? null,
      }))
      .sort((a, b) => a.id.localeCompare(b.id)),
  })
}

export async function readMeasurementCorpusDigestForCatalog(
  ctx: ReadCtx,
  userId: string,
  catalog: Pick<Doc<'learnAssessmentCatalogs'>, 'catalogRevision' | 'instrumentationEpoch' | 'historyBasisVersion' | 'historyCoverageWatermark'>,
  pilotSpaceId?: Id<'learningVoids'>,
  exclude: ReadonlySet<string> = new Set(),
): Promise<{ status: 'ok', cases: Doc<'learnAssessmentCases'>[], digest: string } | { status: 'overflow' }> {
  const all = await ctx.db.query('learnAssessmentCases').withIndex('by_userId_and_pilotSpaceId', q =>
    q.eq('userId', userId).eq('pilotSpaceId', pilotSpaceId)).take(MAX_CORPUS + 1)
  if (all.length > MAX_CORPUS) return { status: 'overflow' }
  const cases = exclude.size > 0 ? all.filter(row => !exclude.has(row._id)) : all
  return { status: 'ok', cases, digest: await computeMeasurementCorpusDigest(catalog, cases) }
}

async function corpus(ctx: ReadCtx, userId: string, catalog: Doc<'learnAssessmentCatalogs'>, exclude: Set<string>, pilotSpaceId?: Id<'learningVoids'>) {
  const result = await readMeasurementCorpusDigestForCatalog(ctx, userId, catalog, pilotSpaceId, exclude)
  if (result.status !== 'ok') fail('comparison_coverage_unknown')
  return { cases: result.cases, digest: result.digest }
}
async function familyGenerationSession(ctx: ReadCtx, userId: string, session: Doc<'studySessions'>, revision: number | undefined) {
  if (session.userId !== userId || session.revision !== revision) return false
  if (session.status === 'planned') return true
  if (session.status !== 'ready' || !await pilotSessionSpace(ctx, session)) return false
  const rows = await ctx.db.query('sessionContent').withIndex('by_userId_and_studySessionId_and_revision', q =>
    q.eq('userId', userId).eq('studySessionId', session._id)).take(2)
  const content = rows[0]
  return rows.length === 1 && content?.status === 'published' && content.generatorVersion === EQUAL_GROUPS_RENDERER
    && content.studyPlanRevisionId === session.studyPlanRevisionId && content.objectiveId === session.primaryObjectiveId
}
export async function requireFamilyJob(ctx: QueryCtx | MutationCtx, userId: string, jobId: Id<'learnJobs'>, leaseToken: string, revision: number) {
  const job = await ctx.db.get(jobId)
  if (!job || job.userId !== userId || job.type !== MEASUREMENT_JOB_TYPE || job.leaseToken !== leaseToken || job.revision !== revision
    || !['leased', 'running'].includes(job.status) || (job.leaseExpiresAt ?? 0) <= Date.now() || !job.familyId || !job.studySessionId) fail('measurement_lease_unavailable')
  const family = await ctx.db.get(job.familyId)
  const session = await getLearnSession(ctx, job.studySessionId)
  if (!family || family.userId !== userId || !session || !await familyGenerationSession(ctx, userId, session, job.expectedSessionRevision)) fail('pins_mismatch')
  const { scope, plan, learningVoid } = await sessionMeasurementScope(ctx, userId, session)
  if (measurementCanonical(capability(family)) !== measurementCanonical(scope) || plan._id !== job.studyPlanRevisionId
    || family.pilotSpaceId !== (hasStoredPilotScope(learningVoid) ? learningVoid._id : undefined)) fail('pins_mismatch')
  await requireMeasurementCapability(ctx, userId)
  return { job, family }
}
export async function beginMeasurementFamily(ctx: MutationCtx, userId: string, args: {
  studySessionId: Id<'studySessions'>, expectedSessionRevision: number, familyKey: string, revision: number,
  coreFormCount: 2 | 3, equivalenceVersion: string, equivalenceDescriptorJson: string, idempotencyKey: string, pilotReserve?: boolean,
}) {
  const ownerCatalog = await requireMeasurementCapability(ctx, userId)
  const session = await getLearnSession(ctx, args.studySessionId)
  if (!session || !await familyGenerationSession(ctx, userId, session, args.expectedSessionRevision)) fail('pins_mismatch')
  const { scope, plan, learningVoid } = await sessionMeasurementScope(ctx, userId, session)
  const inPilot = hasStoredPilotScope(learningVoid)
  if (inPilot && (!await pilotSessionSpace(ctx, session) || args.coreFormCount !== 3) || !inPilot && args.pilotReserve !== undefined) fail('pins_mismatch')
  parseLearnContract(z.strictObject({ familyKey: learnVersionSchema, revision: z.number().int().positive(), equivalenceVersion: learnVersionSchema,
    idempotencyKey: learnTextSchema(128) }), { familyKey: args.familyKey, revision: args.revision, equivalenceVersion: args.equivalenceVersion, idempotencyKey: args.idempotencyKey })
  const descriptor = parseLearnContract(learnMeasurementEquivalenceSchema, JSON.parse(args.equivalenceDescriptorJson))
  const inputDigest = await measurementDigest({ ...args, equivalenceDescriptorJson: measurementCanonical(descriptor), scope, planRevision: plan.recordRevision, adapter: measurementItemAdapters.version })
  const prior = await ctx.db.query('learnJobs').withIndex('by_userId_and_idempotencyKey', q => q.eq('userId', userId).eq('idempotencyKey', args.idempotencyKey)).unique()
  if (prior) {
    if (prior.type !== MEASUREMENT_JOB_TYPE || prior.inputDigest !== inputDigest) fail('idempotency_conflict')
    return { jobId: prior._id, familyId: prior.familyId!, revision: prior.revision, leaseToken: prior.leaseToken ?? null }
  }
  const pilotSpaceId = inPilot ? learningVoid._id : undefined
  const catalog = publicationCatalog(ownerCatalog, inPilot ? learningVoid : undefined)
  const existing = await ctx.db.query('learnMeasurementFamilies').withIndex('by_userId_and_pilotSpaceId_and_familyKey_and_revision', q =>
    q.eq('userId', userId).eq('pilotSpaceId', pilotSpaceId).eq('familyKey', args.familyKey).eq('revision', args.revision)).unique()
  if (existing) fail('family_revision_exists')
  if (inPilot) ctx = await withPilotMembership(ctx, userId, scope.learningVoidId)
  const familyId = await ctx.db.insert('learnMeasurementFamilies', { ...base(userId, scope), familyKey: args.familyKey, revision: args.revision,
    ...(pilotSpaceId ? { pilotSpaceId, pilotReserve: args.pilotReserve ?? false } : {}),
    recordRevision: 1, equivalenceVersion: args.equivalenceVersion, equivalenceDescriptor: descriptor, coreFormCount: args.coreFormCount,
    totalFormCount: 0, validationArtifactDigest: inputDigest, status: 'quarantined', reasonCode: 'candidate_pending' })
  const now = Date.now()
  const leaseToken = crypto.randomUUID()
  const jobId = await ctx.db.insert('learnJobs', { userId, learningVoidId: scope.learningVoidId, blueprintRevisionId: scope.blueprintRevisionId,
    studyPlanRevisionId: plan._id, studySessionId: session._id, familyId, type: MEASUREMENT_JOB_TYPE, status: 'leased', revision: 1,
    idempotencyKey: args.idempotencyKey, inputDigest, requestFingerprint: measurementCanonical({ catalogRevision: catalog.catalogRevision, adapter: measurementItemAdapters.version }),
    expectedSessionRevision: session.revision, expectedBlueprintRecordRevision: scope.blueprintRecordRevision, attempts: 1,
    ...(HAS_PHASE_G_CAPABILITIES ? { publicSourceAuditStatus: 'not_web' as const } : {}),
    providerEnabled: false, providerPolicyVersion: MEASUREMENT_PUBLICATION_VERSION, leaseToken, leaseExpiresAt: now + LEASE_MS,
    checkpoint: 'family_generation_pending', createdAt: now, updatedAt: now })
  return { jobId, familyId, revision: 1, leaseToken }
}
async function existingCase(ctx: ReadCtx, userId: string, fingerprints: Awaited<ReturnType<typeof normalizedInstructionalCaseFingerprints>>, pilotSpaceId?: Id<'learningVoids'>) {
  const scenario = await ctx.db.query('learnAssessmentCases').withIndex('by_userId_and_pilotSpaceId_and_scenarioFingerprint', q =>
    q.eq('userId', userId).eq('pilotSpaceId', pilotSpaceId).eq('scenarioFingerprint', fingerprints.scenarioFingerprint)).take(2)
  const solutions = await ctx.db.query('learnAssessmentCases').withIndex('by_userId_and_pilotSpaceId_and_solutionFingerprint', q =>
    q.eq('userId', userId).eq('pilotSpaceId', pilotSpaceId).eq('solutionFingerprint', fingerprints.solutionFingerprint)).take(2)
  const matches = new Map([...scenario, ...solutions].map(row => [row._id, row]))
  if (matches.size > 1) fail('case_collision')
  const existing = [...matches.values()][0]
  return existing?._id
}
async function insertCase(ctx: MutationCtx, userId: string, fingerprints: Awaited<ReturnType<typeof normalizedInstructionalCaseFingerprints>>, pilotSpaceId?: Id<'learningVoids'>) {
  return ctx.db.insert('learnAssessmentCases', { userId, storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION, ...fingerprints, ...(pilotSpaceId ? { pilotSpaceId } : {}),
    identityPolicyVersion: LEARN_ARTIFACT_CASE_IDENTITY_VERSION, caseKey: `measurement:${await measurementDigest(fingerprints)}`, usageClass: 'unknown', createdAt: Date.now() })
}
async function findCase(ctx: MutationCtx, userId: string, prompt: string, solution: string, pilotSpaceId?: Id<'learningVoids'>) {
  const fingerprints = await normalizedInstructionalCaseFingerprints(prompt, solution)
  return await existingCase(ctx, userId, fingerprints, pilotSpaceId) ?? await insertCase(ctx, userId, fingerprints, pilotSpaceId)
}
export async function stageMeasurementFamily(ctx: MutationCtx, job: Doc<'learnJobs'>, family: Doc<'learnMeasurementFamilies'>) {
  if (job.checkpoint !== 'family_generation_pending' || family.totalFormCount !== 0 || family.status !== 'quarantined'
    || family.reasonCode !== 'candidate_pending') fail('generation_already_consumed')
  const links = await ctx.db.query('learnObjectiveSources').withIndex('by_userId_and_objectiveId_and_sourceSnapshotId', q => q.eq('userId', job.userId).eq('objectiveId', family.objectiveId)).take(65)
  if (!links.length || links.length > 64) fail('unmeasurable_no_t0')
  const sources = await Promise.all(links.map(link => ctx.db.get(link.sourceSnapshotId)))
  if (sources.some(source => !source || source.userId !== job.userId || source.learningVoidId !== family.learningVoidId
    || source.status !== 'user_accepted' || source.effectiveStatus !== 'user_accepted'
    || source.evidencePurgedAt !== undefined || source.rightsStatus !== 'permitted' || source.conflictStatus !== 'clear')) fail('unmeasurable_no_t0')
  const inPilot = family.pilotSpaceId !== undefined
  let keyedContext: KeyedMeasurementGenerationContext | undefined
  if (!inPilot && family.equivalenceDescriptor.responseModality === 'keyed') {
    const validSources = sources as Doc<'learnSourceSnapshots'>[]
    const verifiedExcerpts: VerifiedKeyedSourceExcerpt[] = []
    let sourceWithdrawn = false
    let excerptOverflow = false
    for (let i = 0; i < links.length; i++) {
      const link = links[i]!
      const source = validSources[i]!
      if (link.coverage === 'gap') continue
      const identity = await ctx.db.get(source.sourceIdentityId)
      const latest = await ctx.db.query('learnSourceSnapshots').withIndex('by_userId_and_sourceIdentityId_and_revision', q =>
        q.eq('userId', job.userId).eq('sourceIdentityId', source.sourceIdentityId)).order('desc').first()
      if (!identity || identity.userId !== job.userId || identity.learningVoidId !== family.learningVoidId
        || hasStoredPilotScope(identity) || identity.tombstonedAt !== undefined || latest?._id !== source._id) {
        sourceWithdrawn = true
        break
      }
      if (identity.origin === 'folder_document') {
        const document = identity.folderDocumentId && await ctx.db.get(identity.folderDocumentId)
        if (!document || document.userId !== job.userId || document.status !== 'success'
          || document.contentHash !== source.contentHash || document.sourceRevision !== source.sourceRevision) {
          sourceWithdrawn = true
          break
        }
      }
      if (await isDownstreamPublicSourceWithdrawn(ctx, source, identity, { forceCanonicalCheck: true })) {
        sourceWithdrawn = true
        break
      }
      const rows = await ctx.db.query('learnSourceExcerpts')
        .withIndex('by_userId_and_sourceSnapshotId', q => q.eq('userId', job.userId).eq('sourceSnapshotId', source._id))
        .take(MAX_KEYED_EXCERPTS_PER_SOURCE + 1)
      if (rows.length > MAX_KEYED_EXCERPTS_PER_SOURCE || verifiedExcerpts.length + rows.length > itemLimits.sources) {
        excerptOverflow = true
        break
      }
      if (!rows.length || rows.some(excerpt => excerpt.evidencePurgedAt !== undefined
        || excerpt.rightsStatus !== 'permitted' || !excerpt.excerpt?.trim() || !excerpt.locator?.trim())) {
        sourceWithdrawn = true
        break
      }
      for (const excerpt of rows) {
        verifiedExcerpts.push({ source, excerpt })
      }
    }
    const objective = await ctx.db.get(family.objectiveId)
    const protocolBinding = getFrozenLearnMeasurementProtocol()?.scoringBinding ?? null
    const protocolMismatch = protocolBinding !== null && (
      protocolBinding.kind !== 'deterministic'
      || protocolBinding.thresholdVersion !== family.equivalenceDescriptor.thresholdVersion
    )
    keyedContext = {
      excerpts: verifiedExcerpts,
      sourceWithdrawn,
      excerptOverflow,
      objective,
      scoringBinding: protocolBinding && !protocolMismatch ? protocolBinding : null,
      protocolMismatch,
    }
  }
  const candidate = inPilot ? await equalGroupsFamilyRenderer.render(ctx, family, links)
    : await measurementItemAdapters.generate({
      job,
      family,
      sources: sources as Doc<'learnSourceSnapshots'>[],
      ...(keyedContext !== undefined ? { keyedContext } : {}),
    })
  const generated = parseLearnContract(generationSchema, candidate, MAX_BYTES)
  const pilotSpaceId = await measurementPilotSpace(ctx, family, isEqualGroupsRenderer(generated.generatorVersion))
  if (pilotSpaceId) ctx = await withPilotMembership(ctx, job.userId, pilotSpaceId)
  for (const member of generated.members) assertMeasurementEvidenceRows(member.claims)
  if (new Set(generated.members.map(member => member.formLabel)).size !== generated.members.length
    || generated.members.filter(member => !member.reserve).map(member => member.formLabel).sort().join('') !== 'ABC'.slice(0, family.coreFormCount)) fail('family_members_invalid')
  const inputDigest = job.inputDigest ?? fail('pins_mismatch')
  const pendingId = 'x'.repeat(64)
  const inventory = await Promise.all(generated.members.map(async member => {
    const claimManifest = await Promise.all(member.claims.map(async claim => ({ ...claim, claimDigest: await measurementDigest(claim.claim) })))
    const issued = member.deliveredOptions !== undefined
      && member.responseSpec.kind === 'keyed'
      && member.privateScoring.kind === 'keyed'
      ? issueServerDeliveredOptions(member.deliveredOptions, member.privateScoring)
      : null
    const deliveredOptions = issued ? issued.deliveredOptions : member.deliveredOptions
    const privateScoring = issued ? issued.privateScoring : member.privateScoring
    const promptDigest = await measurementDigest(measurementPromptDigestPayload({
      prompt: member.prompt,
      declaredStimulus: member.declaredStimulus,
      responseSpec: member.responseSpec,
      ...(deliveredOptions === undefined ? {} : { deliveredOptions }),
    }))
    const scoringSpecDigest = await measurementDigest({ payload: privateScoring, referenceSolution: member.referenceSolution, derivation: member.derivation, scoringBinding: member.scoringBinding })
    const supportManifestDigest = await measurementDigest(claimManifest)
    const item = { ...base(job.userId, family), familyId: family._id, familyRevision: family.revision,
      itemKey: `${family.familyKey}:${member.formLabel}`, revision: family.revision, formLabel: member.formLabel, reserve: member.reserve,
      prompt: member.prompt, ...(member.declaredStimulus === null ? {} : { declaredStimulus: member.declaredStimulus }), promptDigest, responseSpec: member.responseSpec,
      ...(deliveredOptions === undefined ? {} : { deliveredOptions }),
      scoringSpecRevision: family.revision, scoringSpecDigest, generatorVersion: generated.generatorVersion, generationJobId: job._id,
      inputDigest, catalogRevision: 0, supportManifestDigest, status: 'candidate' as const }
    const spec = { ...base(job.userId, family), revision: family.revision,
      digest: scoringSpecDigest, payload: privateScoring, referenceSolution: member.referenceSolution, derivation: member.derivation, scoringBinding: member.scoringBinding }
    if (getDocumentSize({ ...item, caseId: pendingId, scoringSpecId: pendingId, publicationValidationId: pendingId, status: 'quarantined' }, { customIdLength: 64 }) > STAGED_ITEM_BYTES
      || getDocumentSize({ ...spec, itemId: pendingId }, { customIdLength: 64 }) > STAGED_SCORING_SPEC_BYTES) throw new MeasurementItemBoundsError('item_payload_limit')
    return { item, spec, claimManifest }
  }))
  const pilotCases = pilotSpaceId ? await Promise.all(inventory.map(async ({ item, spec }) => {
    const pins = await normalizedInstructionalCaseFingerprints(item.prompt, spec.referenceSolution)
    return { pins, id: await existingCase(ctx, job.userId, pins, pilotSpaceId) }
  })) : null
  if (pilotCases && (new Set(pilotCases.map(row => row.pins.scenarioFingerprint)).size !== pilotCases.length
    || new Set(pilotCases.map(row => row.pins.solutionFingerprint)).size !== pilotCases.length)) fail('case_collision')
  for (const [index, { item, spec, claimManifest }] of inventory.entries()) {
    const pilotCase = pilotCases?.[index]
    const caseId = pilotCase ? pilotCase.id ?? await insertCase(ctx, job.userId, pilotCase.pins, pilotSpaceId)
      : await findCase(ctx, job.userId, item.prompt, spec.referenceSolution)
    const itemId = await ctx.db.insert('learnMeasurementItems', { ...item, caseId })
    const scoringSpecId = await ctx.db.insert('learnMeasurementScoringSpecs', { ...spec, itemId })
    await ctx.db.patch(itemId, { scoringSpecId })
    for (const claim of claimManifest) {
      const { supports, ...fields } = claim
      const claimId = await ctx.db.insert('learnMeasurementClaims', { ...base(job.userId, family), itemId, scoringSpecId, ...fields })
      for (const support of supports) await ctx.db.insert('learnMeasurementSupports', { ...base(job.userId, family), claimId, itemId, scoringSpecId, ...support })
    }
  }
  await ctx.db.patch(family._id, { totalFormCount: generated.members.length, reasonCode: 'validation_pending', recordRevision: family.recordRevision + 1 })
  await ctx.db.patch(job._id, { status: 'running', checkpoint: 'family_validation_pending', revision: job.revision + 1, updatedAt: Date.now() })
  return { status: 'quarantined' as const, revision: job.revision + 1 }
}

export const equalGroupsFamilyRenderer = {
  async render(ctx: ReadCtx, family: Doc<'learnMeasurementFamilies'>, links: Doc<'learnObjectiveSources'>[]) {
    const pilot = await readPilotSpace(ctx, family.userId, family.learningVoidId)
    if (!pilot || pilot.objectiveId !== family.objectiveId || family.coreFormCount !== 3 || family.pilotReserve === undefined
      || links.length !== 1 || links[0]!.coverage === 'gap') fail('comparison_coverage_unknown')
    const source = await readSeparationSource(ctx, family.userId, links[0]!.sourceSnapshotId)
    const scoringBinding = getFrozenLearnMeasurementProtocol()?.scoringBinding
    const lossFixture = process.env.NODE_ENV === 'test' && scoringBinding?.kind === 'model'
    if (!source || source.snapshot.learningVoidId !== family.learningVoidId || !scoringBinding
      || scoringBinding.kind !== 'deterministic' && !lossFixture) fail('comparison_coverage_unknown')
    const pin = {
      sourceSnapshotId: source.snapshot._id, sourceSnapshotRevision: source.projection.revision, sourceRecordRevision: source.projection.recordRevision,
      sourceRevision: source.projection.sourceRevision, sourceContentHash: source.projection.contentHash,
      sourceExcerptId: source.excerpt._id, excerptDigest: await measurementDigest(source.projection.text), locatorDigest: await measurementDigest(source.projection.locator),
      supportRevision: 1, rightsStatus: 'permitted', accessStatus: 'available', conflictStatus: 'none', entailment: 'entailed',
      verifierVersion: EQUAL_GROUPS_RENDERER, verifierModel: 'deterministic-pack',
    } as const
    const support: Support = { ...pin, supportDigest: await measurementDigest(pin) }
    const labels = family.pilotReserve ? 'ABCD' : 'ABC'
    return { generatorVersion: lossFixture ? EQUAL_GROUPS_LOSS_RENDERER : EQUAL_GROUPS_RENDERER,
      members: [...labels].map(label => {
        const form = renderEqualGroupsCheck(label, lossFixture)!
        return { ...form, scoringBinding, claims: form.claims.map(claim => ({ ...claim, supports: [support] })) }
      }) }
  },
}
type Loaded = Awaited<ReturnType<typeof loadFamily>>

export function requiresKeyedFamilyEvidence(item: Doc<'learnMeasurementItems'>) {
  return item.generatorVersion === KEYED_MEASUREMENT_GENERATOR_VERSION || item.generatorVersion === LEGACY_FACTUAL_GENERATOR_VERSION
}

async function loadFamily(ctx: QueryCtx | MutationCtx, family: Doc<'learnMeasurementFamilies'>) {
  const userId = family.userId
  const learningVoid = await requireMeasurementScope(ctx, userId, family)
  if (family.pilotSpaceId !== (hasStoredPilotScope(learningVoid) ? learningVoid._id : undefined)) fail('pins_mismatch')
  const objective = (await ctx.db.get(family.objectiveId))!
  if (!objective.assessmentContract || typeof objective.assessmentContract === 'string') fail('pins_mismatch')
  const items = await ctx.db.query('learnMeasurementItems').withIndex('by_userId_and_familyId_and_familyRevision_and_formLabel', q => q.eq('userId', userId).eq('familyId', family._id).eq('familyRevision', family.revision)).take(7)
  if (items.length < 2 || items.length > 6 || items.length !== family.totalFormCount) fail('family_members_invalid')
  const completeEvidence = items.some(requiresKeyedFamilyEvidence)
  if (completeEvidence && items.some(item => item.generatorVersion !== items[0]!.generatorVersion)) fail('pins_mismatch')
  const members: Array<{ item: Doc<'learnMeasurementItems'>, spec: Doc<'learnMeasurementScoringSpecs'>, member: Member, caseRow: Case }> = []
  const excerpts = new Map<Id<'learnSourceExcerpts'>, Doc<'learnSourceExcerpts'>>()
  const sources = new Map<Id<'learnSourceSnapshots'>, Doc<'learnSourceSnapshots'>>()
  const evidenceChecks = new Map<string, { source: Doc<'learnSourceSnapshots'>, excerpt: Doc<'learnSourceExcerpts'> }>()
  const links = await ctx.db.query('learnObjectiveSources').withIndex('by_userId_and_objectiveId_and_sourceSnapshotId', q =>
    q.eq('userId', userId).eq('objectiveId', family.objectiveId)).take(itemLimits.sources + 1)
  for (const item of items) {
    const spec = item.scoringSpecId && await ctx.db.get(item.scoringSpecId)
    const caseRow = await ctx.db.get(item.caseId)
    if (!spec || !caseRow || caseRow.userId !== userId || caseRow.pilotSpaceId !== family.pilotSpaceId || spec.userId !== userId || spec.itemId !== item._id
      || [family, item, spec].some(row => row.evidenceStatus !== 'available' || row.invalidatedAt !== undefined || measurementCanonical(capability(row)) !== measurementCanonical(capability(family)))
      || spec.revision !== item.scoringSpecRevision || !item.prompt || !spec.payload || !spec.referenceSolution || !spec.derivation) fail('evidence_unavailable')
    const claims = await readMeasurementClaims(ctx, userId, item._id, itemLimits.claims)
    const claimManifest = []
    for (const claim of claims) {
      if (claim.evidenceStatus !== 'available' || claim.invalidatedAt !== undefined || !claim.claim || claim.scoringSpecId !== spec._id
        || await measurementDigest(claim.claim) !== claim.claimDigest) fail('claim_pins_mismatch')
      const rows = await readMeasurementSupports(ctx, userId, claim._id, itemLimits.supportsPerClaim)
      const supports: Support[] = []
      for (const row of rows) {
        if (row.evidenceStatus !== 'available' || row.invalidatedAt !== undefined || row.itemId !== item._id || row.scoringSpecId !== spec._id) fail('evidence_unavailable')
        const pin = learnMeasurementSupportSchema.parse(measurementSupportPins(row))
        const { supportDigest, supportRevision: _revision, verifierVersion: _version, verifierModel: _model, ...evidencePins } = pin
        const { supportDigest: _digest, ...supportFields } = pin
        if (await measurementDigest(supportFields) !== supportDigest) fail('support_pins_mismatch')
        const evidenceKey = measurementCanonical(evidencePins)
        const verifiedEvidence = evidenceChecks.get(evidenceKey) ?? await liveSupport(
          ctx,
          userId,
          family,
          pin,
          links.length <= itemLimits.sources ? links : null,
          { learningVoid, forceCanonicalCheck: completeEvidence || undefined },
        )
        evidenceChecks.set(evidenceKey, verifiedEvidence)
        excerpts.set(verifiedEvidence.excerpt._id, verifiedEvidence.excerpt)
        sources.set(verifiedEvidence.source._id, verifiedEvidence.source)
        if (excerpts.size > itemLimits.sources) fail('comparison_coverage_unknown')
        supports.push(pin)
      }
      claimManifest.push({ order: claim.order, part: claim.part, claim: claim.claim, claimDigest: claim.claimDigest, revision: claim.revision, supports })
    }
    assertMeasurementEvidenceRows(claimManifest)
    if (await measurementDigest(claimManifest) !== item.supportManifestDigest || await measurementDigest({ payload: spec.payload,
      referenceSolution: spec.referenceSolution, derivation: spec.derivation, scoringBinding: spec.scoringBinding }) !== item.scoringSpecDigest
      || spec.digest !== item.scoringSpecDigest || await measurementDigest(measurementPromptDigestPayload({
        prompt: item.prompt, declaredStimulus: item.declaredStimulus ?? null, responseSpec: item.responseSpec,
        ...(item.deliveredOptions === undefined ? {} : { deliveredOptions: item.deliveredOptions }),
      })) !== item.promptDigest) fail('item_pins_mismatch')
    const member = memberSchema.parse({ formLabel: item.formLabel, reserve: item.reserve, prompt: item.prompt, declaredStimulus: item.declaredStimulus ?? null,
      responseSpec: item.responseSpec, ...(item.deliveredOptions === undefined ? {} : { deliveredOptions: item.deliveredOptions }),
      privateScoring: spec.payload, referenceSolution: spec.referenceSolution, derivation: spec.derivation,
      scoringBinding: spec.scoringBinding, claims: claimManifest.map(({ claimDigest: _digest, ...claim }) => claim) })
    // The frozen shared validator also enforces modality, deterministic scoring and source bounds.
    const publicationValidationId = item.publicationValidationId ?? family.validationId ?? 'pending-validation'
    const publication = { version: LEARN_V2_MEASUREMENT_VERSION, ...capability(family),
      pins: itemPins(item, family, publicationValidationId), prompt: member.prompt, declaredStimulus: member.declaredStimulus, responseSpec: member.responseSpec,
      ...(member.deliveredOptions === undefined ? {} : { deliveredOptions: member.deliveredOptions }),
      privateScoring: member.privateScoring, referenceSolution: member.referenceSolution, derivation: member.derivation,
      scoringBinding: member.scoringBinding, claims: claimManifest }
    try { learnSerializedBytes(publication, itemLimits.publicationBytes) }
    catch (error) {
      if (!(error instanceof LearnInputValidationError)) throw error
      throw new MeasurementItemBoundsError('item_payload_limit')
    }
    parseLearnContract(learnMeasurementPublicationCandidateSchema, publication, itemLimits.publicationBytes)
    if (member.deliveredOptions !== undefined && (!hasServerIssuedDeliveredOptionIds(member.deliveredOptions)
      || detectMeasurementDeliveredOptionsLeak({
        prompt: member.prompt,
        declaredStimulus: member.declaredStimulus,
        deliveredOptions: member.deliveredOptions,
        rubrics: [objective.assessmentContract],
        privateScoring: member.privateScoring.kind === 'keyed' ? member.privateScoring : null,
        referenceSolution: member.referenceSolution,
        derivation: member.derivation,
      }).leaked)) {
      fail('item_pins_mismatch')
    }
    const contract = objective.assessmentContract
    let itemRubric: { version: string, criteria: typeof contract.criteria, essentialCriterionKeys?: string[] }
    if (member.privateScoring.kind === 'bounded_rubric') {
      if (contract.version === LEARN_V2_ASSESSMENT_V2_VERSION) {
        const payloadCriterionKeys = new Set(member.privateScoring.criteria.map(criterion => criterion.key))
        if (!contract.essentialCriterionKeys.length || contract.essentialCriterionKeys.some(key => !payloadCriterionKeys.has(key))) {
          fail('pins_mismatch')
        }
        itemRubric = {
          version: contract.version,
          criteria: member.privateScoring.criteria,
          essentialCriterionKeys: [...contract.essentialCriterionKeys],
        }
      } else {
        itemRubric = { version: contract.version, criteria: member.privateScoring.criteria }
      }
    } else {
      itemRubric = contract.version === LEARN_V2_ASSESSMENT_V2_VERSION
        ? { version: contract.version, criteria: contract.criteria, essentialCriterionKeys: [...contract.essentialCriterionKeys] }
        : { version: contract.version, criteria: contract.criteria }
    }
    const scoringInput = { rubric: itemRubric, challenge: member.prompt,
      ...(member.privateScoring.kind === 'bounded_rubric' ? { declaredStimulus: member.declaredStimulus } : {}),
      learnerResponse: 'x', evidence: claimManifest.flatMap(claim => claim.supports.map(pin => ({ claim: claim.claim, excerpt: excerpts.get(pin.sourceExcerptId)!.excerpt! })))
        .map((row, index) => ({ alias: `S${index + 1}`, ...row })) }
    assertMeasurementScoringContract(scoringInput, member.scoringBinding)
    const expected = member.privateScoring.kind === 'keyed'
      ? member.privateScoring.acceptedSets.map(keys => ({ kind: 'keyed' as const, keys }))
      : member.privateScoring.kind === 'ordered' ? [{ kind: 'ordered' as const, entries: member.privateScoring.expected }]
        : member.privateScoring.kind === 'numeric' ? [{ kind: 'numeric' as const, value: member.privateScoring.expected, unit: member.privateScoring.unit }] : []
    for (const payload of expected) assertMeasurementScoringContract({ ...scoringInput, learnerResponse: measurementLearnerResponse(payload) }, member.scoringBinding, true)
    members.push({ item, spec, member, caseRow })
  }
  // liveSupport checks every pinned row. Also check the converse on validation,
  // publication and subsequent reads: no new link or excerpt may go unseen.
  if (completeEvidence) {
    if (links.length > itemLimits.sources) fail('comparison_coverage_unknown')
    const unvisited = new Set(excerpts.keys())
    for (const link of links) {
      if (link.coverage === 'gap') continue
      if (!sources.has(link.sourceSnapshotId)) fail('evidence_unavailable')
      const rows = await ctx.db.query('learnSourceExcerpts')
        .withIndex('by_userId_and_sourceSnapshotId', q => q.eq('userId', userId).eq('sourceSnapshotId', link.sourceSnapshotId))
        .take(MAX_KEYED_EXCERPTS_PER_SOURCE + 1)
      if (!rows.length || rows.length > MAX_KEYED_EXCERPTS_PER_SOURCE
        || rows.some(row => !unvisited.delete(row._id))) fail('evidence_unavailable')
    }
    if (unvisited.size) fail('evidence_unavailable')
  }
  if (excerpts.size > itemLimits.sources || new Set(members.map(row => row.item.caseId)).size !== members.length
    || members.filter(row => !row.item.reserve).map(row => row.item.formLabel).sort().join('') !== 'ABC'.slice(0, family.coreFormCount)) fail('case_collision')
  const manifestDigest = await measurementDigest({ scope: capability(family), revision: family.revision, equivalenceVersion: family.equivalenceVersion,
    descriptor: family.equivalenceDescriptor, coreFormCount: family.coreFormCount, validator: measurementItemAdapters.version, novelty: MEASUREMENT_NOVELTY_VERSION,
    members: members.map(({ item, caseRow }) => ({ itemId: item._id, revision: item.revision, caseId: item.caseId, formLabel: item.formLabel, reserve: item.reserve,
      prompt: item.promptDigest, scoring: item.scoringSpecDigest, supports: item.supportManifestDigest, generator: item.generatorVersion, input: item.inputDigest,
      scenario: caseRow.scenarioFingerprint, solution: caseRow.solutionFingerprint, identity: caseRow.identityPolicyVersion })) })
  return { members, excerpts: [...excerpts.values()], sources: [...sources.values()], manifestDigest, learningVoid, objective }
}
function itemPins(item: Doc<'learnMeasurementItems'>, family: Doc<'learnMeasurementFamilies'>, validationId: string): LearnMeasurementItemPins {
  return { itemId: item._id, itemRevision: item.revision, promptDigest: item.promptDigest, caseId: item.caseId, familyId: family._id,
    familyRevision: family.revision, formLabel: item.formLabel as LearnMeasurementItemPins['formLabel'], equivalenceVersion: family.equivalenceVersion,
    noveltyPolicyVersion: MEASUREMENT_NOVELTY_VERSION, scoringSpecId: item.scoringSpecId!, scoringSpecRevision: item.scoringSpecRevision,
    scoringSpecDigest: item.scoringSpecDigest, supportManifestDigest: item.supportManifestDigest, publicationValidationId: validationId as Id<'learnMeasurementValidations'> }
}
function passed(decision: Decision) { return decision.decision === 'pass' && decision.coverage === 'complete' }

async function measurementPilotSpace(ctx: ReadCtx, family: Doc<'learnMeasurementFamilies'>, pack: boolean) {
  if (!pack) {
    if (family.pilotSpaceId !== undefined) fail('comparison_coverage_unknown')
    return undefined
  }
  const pilot = await readPilotSpace(ctx, family.userId, family.learningVoidId)
  if (pilot?.objectiveId !== family.objectiveId || pilot.space._id !== family.pilotSpaceId) fail('comparison_coverage_unknown')
  return pilot.space._id
}

async function compareMeasurementFamily(ctx: MutationCtx, catalog: Doc<'learnAssessmentCatalogs'>, family: Doc<'learnMeasurementFamilies'>,
  jobId: Id<'learnJobs'>, loaded: Loaded, compared: Awaited<ReturnType<typeof corpus>>, pilotSpaceId?: Id<'learningVoids'>) {
  const checks = pilotSpaceId ? await readStagedSeparationChecks(ctx, family, jobId, loaded.members) : null
  if (pilotSpaceId && !checks) fail('comparison_coverage_unknown')
  const fingerprints = new Set<string>()
  for (const { caseRow } of loaded.members) {
    if (caseRow.usageClass !== 'unknown' || caseRow.reservedAt !== undefined || caseRow.identityPolicyVersion !== LEARN_ARTIFACT_CASE_IDENTITY_VERSION) fail('case_collision')
    for (const fingerprint of [caseRow.scenarioFingerprint, caseRow.solutionFingerprint]) {
      if (fingerprints.has(fingerprint) || compared.cases.some(row => row.scenarioFingerprint === fingerprint || row.solutionFingerprint === fingerprint)) fail('case_collision')
      fingerprints.add(fingerprint)
    }
  }
  let teaching = null
  if (pilotSpaceId && checks) {
    for (const { caseRow } of loaded.members) {
      const prior = await ctx.db.query('learnAssessmentExposures').withIndex('by_userId_and_caseId_and_serverTime', q =>
        q.eq('userId', catalog.userId).eq('caseId', caseRow._id)).first()
      if (prior) fail('case_collision')
    }
    const inventory = await readPublishedSeparationTeaching(ctx, catalog, compared.cases, pilotSpaceId)
    if (inventory === 'incomplete') throw new ConvexError(SEPARATION_VERIFICATION_INCOMPLETE)
    teaching = inventory
  }
  const semantic = await measurementItemAdapters.compare({ purpose: 'measurement', content: loaded.members.map(row => row.member), corpus: compared.cases,
    sources: loaded.excerpts, corpusDigest: compared.digest, separation: checks && teaching ? {
      checks: checks.map(check => check.projection),
      teaching: [...new Map(teaching.map(member => [member.pins.teachingInventoryDigest, member.projection])).values()],
    } : undefined })
  if (!passed(semantic) || pilotSpaceId && (!checks || !teaching)) fail(semantic.decision === 'reject' ? 'case_collision' : 'comparison_coverage_unknown')
  return checks && teaching ? { checks, teaching } : null
}

export async function validateMeasurementFamily(ctx: MutationCtx, job: Doc<'learnJobs'>, family: Doc<'learnMeasurementFamilies'>) {
  if (job.checkpoint !== 'family_validation_pending' || family.status !== 'quarantined' || family.reasonCode !== 'validation_pending') fail('validation_already_consumed')
  const loaded = await loadFamily(ctx, family)
  const ownerCatalog = await requireMeasurementCapability(ctx, job.userId)
  const pilotSpaceId = await measurementPilotSpace(ctx, family, loaded.members.some(({ item }) => isEqualGroupsRenderer(item.generatorVersion)))
  const catalog = publicationCatalog(ownerCatalog, pilotSpaceId ? loaded.learningVoid : undefined)
  if (pilotSpaceId && await hasRevokedPilotEvidence(ctx, job.userId, pilotSpaceId)) fail('evidence_unavailable')
  const compared = await corpus(ctx, job.userId, catalog, new Set(loaded.members.map(row => row.item.caseId)), pilotSpaceId)
  await compareMeasurementFamily(createArtifactLineageReadContext(ctx).ctx, catalog, family, job._id, loaded, compared, pilotSpaceId)
  if (pilotSpaceId) ctx = await withPilotMembership(ctx, job.userId, pilotSpaceId)
  const first = loaded.members[0]!.member
  const criteria = (member: Member) => member.privateScoring.kind === 'bounded_rubric' ? member.privateScoring.criteria : { kind: member.privateScoring.kind }
  if (family.equivalenceDescriptor.responseModality !== first.responseSpec.kind
    || family.equivalenceDescriptor.criteriaDigest !== await measurementDigest(criteria(first))
    || family.equivalenceDescriptor.thresholdVersion !== first.scoringBinding.thresholdVersion
    || loaded.members.some(({ member }) => measurementCanonical(member.responseSpec) !== measurementCanonical(first.responseSpec)
      || (member.deliveredOptions !== undefined) !== (first.deliveredOptions !== undefined)
      || measurementCanonical(member.scoringBinding) !== measurementCanonical(first.scoringBinding)
      || measurementCanonical(criteria(member)) !== measurementCanonical(criteria(first)))) fail('form_comparability_unknown')
  if (!passed(await measurementItemAdapters.equivalence({
    family,
    members: loaded.members.map(row => row.member),
    excerpts: loaded.excerpts,
    sources: loaded.sources,
  }))) fail('form_comparability_unknown')
  const artifacts: MeasurementHarnessArtifact[] = []
  for (const row of loaded.members) {
    const parts = new Set(row.member.claims.map(claim => claim.part))
    const required = ['solution', row.member.privateScoring.kind === 'bounded_rubric' ? 'rubric' : 'key', ...(row.member.declaredStimulus ? ['stimulus'] : [])]
    const input = {
      family,
      objective: loaded.objective,
      generatorVersion: row.item.generatorVersion,
      member: row.member,
      itemDigest: row.item.promptDigest,
      scoringDigest: row.item.scoringSpecDigest,
      sourceKeyDigest: row.item.supportManifestDigest,
      excerpts: loaded.excerpts,
      sources: loaded.sources,
    }
    const correctness = await measurementItemAdapters.sourceKey(input)
    if (!passed(correctness) || required.some(part => !parts.has(part as Member['claims'][number]['part']) || !correctness.coveredParts.includes(part as Member['claims'][number]['part']))) fail('source_key_coverage_unknown')
    const artifact = await measurementItemAdapters.harness(input)
    if (!artifact || artifact.version !== MEASUREMENT_HARNESS_VERSION || !/^sha256:[a-f0-9]{64}$/.test(artifact.artifactDigest)
      || artifact.itemDigest !== input.itemDigest || artifact.scoringDigest !== input.scoringDigest || artifact.sourceKeyDigest !== input.sourceKeyDigest
      || !Object.values(artifact.checks).every(value => value === true) || Object.keys(artifact.checks).sort().join(',') !== 'injection,partial,scorer,sourceKeyProof,wrong'
      || !['offline_contract_only', 'live_validated'].includes(artifact.evidenceStatus)) fail('harness_artifact_unavailable')
    artifacts.push(artifact)
  }
  const artifactDigest = await measurementDigest({ manifest: loaded.manifestDigest, artifacts })
  const reasonCode = artifacts.some(artifact => artifact.evidenceStatus === 'offline_contract_only') ? 'offline_contract_only' : 'validated_inventory'
  if (pilotSpaceId && loaded.learningVoid.pilotCatalogRevision === undefined) await ctx.db.patch(pilotSpaceId, { pilotCatalogRevision: catalog.catalogRevision })
  const insertValidation = (subject: Doc<'learnMeasurementValidations'>['subject'], check: Doc<'learnMeasurementValidations'>['check']) => ctx.db.insert('learnMeasurementValidations', {
    ...base(job.userId, family), subject, subjectRevision: family.revision, subjectDigest: loaded.manifestDigest, check, decision: 'pass', reasonCode,
    validatorVersion: measurementItemAdapters.version, validatorModel: null, promptVersion: MEASUREMENT_PUBLICATION_VERSION,
    harnessArtifactDigest: artifactDigest, comparedCatalogRevision: catalog.catalogRevision, corpusDigest: compared.digest, coverageWatermark: catalog.historyCoverageWatermark,
  })
  const validationId = await insertValidation({ kind: 'family', familyId: family._id }, 'comparable_forms')
  for (const { item, spec, caseRow } of loaded.members) {
    await insertValidation({ kind: 'item', itemId: item._id }, 'source_key_correctness')
    await insertValidation({ kind: 'scoring_spec', scoringSpecId: spec._id }, 'source_key_correctness')
    const identityValidationId = await insertValidation({ kind: 'case', caseId: caseRow._id }, 'same_case_novelty')
    await ctx.db.patch(caseRow._id, { identityValidationId })
    const publicationValidationId = await insertValidation({ kind: 'item', itemId: item._id }, 'publication')
    await ctx.db.patch(item._id, { publicationValidationId, catalogRevision: catalog.catalogRevision, status: 'quarantined' })
  }
  await ctx.db.patch(family._id, { validationId, validationArtifactDigest: artifactDigest, reasonCode, recordRevision: family.recordRevision + 1 })
  await ctx.db.patch(job._id, { checkpoint: 'family_publication_pending', publicationValidationId: validationId, revision: job.revision + 1, updatedAt: Date.now() })
  return { status: 'validated' as const, revision: job.revision + 1, evidenceStatus: reasonCode }
}
async function requireValidation(ctx: ReadCtx, family: Doc<'learnMeasurementFamilies'>, loaded: Loaded) {
  const validation = family.validationId && await ctx.db.get(family.validationId)
  if (!validation || validation.userId !== family.userId || validation.subject.kind !== 'family' || validation.subject.familyId !== family._id
    || validation.check !== 'comparable_forms' || validation.decision !== 'pass' || validation.evidenceStatus !== 'available' || validation.invalidatedAt !== undefined
    || validation.subjectRevision !== family.revision || validation.subjectDigest !== loaded.manifestDigest || validation.harnessArtifactDigest !== family.validationArtifactDigest
    || validation.validatorVersion !== measurementItemAdapters.version
    || measurementCanonical(capability(validation)) !== measurementCanonical(capability(family))) fail('validation_pins_mismatch')
  for (const { item, caseRow, member } of loaded.members) {
    // Pre-existing approvals did not prove factual distractors. Recheck v1
    // against its original question without granting it matching semantics.
    if (item.generatorVersion === LEGACY_FACTUAL_GENERATOR_VERSION && !passed(await verifyKeyedSourceKey({
      member, family, objective: loaded.objective, generatorVersion: item.generatorVersion,
      itemDigest: item.promptDigest, scoringDigest: item.scoringSpecDigest, sourceKeyDigest: item.supportManifestDigest,
      excerpts: loaded.excerpts, sources: loaded.sources,
    }))) fail('source_key_coverage_unknown')
    const publication = item.publicationValidationId && await ctx.db.get(item.publicationValidationId)
    const novelty = caseRow.identityValidationId && await ctx.db.get(caseRow.identityValidationId)
    if (!publication || !novelty || publication.subject.kind !== 'item' || publication.subject.itemId !== item._id || publication.check !== 'publication'
      || novelty.subject.kind !== 'case' || novelty.subject.caseId !== caseRow._id || novelty.check !== 'same_case_novelty'
      || [publication, novelty].some(row => row.userId !== family.userId || row.decision !== 'pass' || row.evidenceStatus !== 'available' || row.invalidatedAt !== undefined
        || row.subjectRevision !== family.revision || row.subjectDigest !== loaded.manifestDigest || row.harnessArtifactDigest !== family.validationArtifactDigest
        || row.validatorVersion !== measurementItemAdapters.version || row.comparedCatalogRevision !== validation.comparedCatalogRevision
        || row.corpusDigest !== validation.corpusDigest || row.coverageWatermark !== validation.coverageWatermark
        || measurementCanonical(capability(row)) !== measurementCanonical(capability(family)))) fail('validation_pins_mismatch')
  }
  return validation
}
export async function publishMeasurementFamily(ctx: MutationCtx, job: Doc<'learnJobs'>, family: Doc<'learnMeasurementFamilies'>) {
  if (job.checkpoint !== 'family_publication_pending' || family.status !== 'quarantined'
    || !['offline_contract_only', 'validated_inventory'].includes(family.reasonCode) || family.validationId !== job.publicationValidationId) fail('publication_not_validated')
  const loaded = await loadFamily(ctx, family)
  const validation = await requireValidation(ctx, family, loaded)
  const ownerCatalog = await requireMeasurementCapability(ctx, job.userId)
  const pilotSpaceId = await measurementPilotSpace(ctx, family, loaded.members.some(({ item }) => isEqualGroupsRenderer(item.generatorVersion)))
  const catalog = publicationCatalog(ownerCatalog, pilotSpaceId ? loaded.learningVoid : undefined)
  if (pilotSpaceId && await hasRevokedPilotEvidence(ctx, job.userId, pilotSpaceId)) fail('evidence_unavailable')
  const compared = await corpus(ctx, job.userId, catalog, new Set(loaded.members.map(row => row.item.caseId)), pilotSpaceId)
  if (catalog.catalogRevision !== validation.comparedCatalogRevision || compared.digest !== validation.corpusDigest
    || catalog.historyCoverageWatermark !== validation.coverageWatermark) fail('catalog_revision_conflict')
  if (loaded.members.some(({ item, caseRow }) => caseRow.usageClass !== 'unknown' || caseRow.reservedAt !== undefined || item.status !== 'quarantined')) fail('case_collision')
  if (pilotSpaceId) {
    ctx = await withPilotMembership(ctx, job.userId, pilotSpaceId)
    const bounded = createArtifactLineageReadContext(ctx).ctx
    const separation = await compareMeasurementFamily(bounded, catalog, family, job._id, loaded, compared, pilotSpaceId)
    if (!separation) fail('comparison_coverage_unknown')
    await writeSeparationProofs(bounded, catalog, pilotSpaceId, separation.teaching, separation.checks)
  }
  const now = Date.now()
  for (const { item, caseRow } of loaded.members) {
    await ctx.db.patch(caseRow._id, { usageClass: 'measurement_reserved', reservedAt: now })
    await ctx.db.patch(item._id, { status: 'published' })
  }
  const catalogRevision = await advancePublicationCatalog(ctx.db, catalog, pilotSpaceId)
  await ctx.db.patch(family._id, { status: 'provisional_equivalent', recordRevision: family.recordRevision + 1 })
  await ctx.db.patch(job._id, { status: 'succeeded', checkpoint: undefined, leaseToken: undefined, leaseExpiresAt: undefined,
    revision: job.revision + 1, updatedAt: now })
  return { status: 'published' as const, familyId: family._id, catalogRevision, evidenceStatus: validation.reasonCode }
}
export async function quarantineMeasurementFamily(ctx: MutationCtx, family: Doc<'learnMeasurementFamilies'>, reason: string, retire = false) {
  await ctx.db.patch(family._id, { status: retire ? 'retired' : 'quarantined', reasonCode: reason, recordRevision: family.recordRevision + 1 })
  await appendTodayDependencyEvent(ctx, family.userId, { learningVoidId: family.learningVoidId, invalidatedFamilyId: family._id }, Date.now())
  if (family.hasTodayAuthorities) await invalidateTodayAuthority(ctx, family.userId, [family._id])
  const items = await ctx.db.query('learnMeasurementItems').withIndex('by_userId_and_familyId_and_familyRevision_and_formLabel', q => q.eq('userId', family.userId).eq('familyId', family._id).eq('familyRevision', family.revision)).take(7)
  for (const item of items) await ctx.db.patch(item._id, { status: retire ? 'retired' : 'quarantined' })
}
export async function getValidatedMeasurementFamily(ctx: QueryCtx | MutationCtx, userId: string, familyId: Id<'learnMeasurementFamilies'>) {
  await requireMeasurementCapability(ctx, userId)
  const family = await ctx.db.get(familyId)
  if (!family || family.userId !== userId || family.status !== 'provisional_equivalent' && family.status !== 'empirically_supported') fail('family_quarantined')
  const loaded = await loadFamily(ctx, family)
  const pilotSpaceId = await measurementPilotSpace(ctx, family, loaded.members.some(({ item }) => isEqualGroupsRenderer(item.generatorVersion)))
  await requireValidation(ctx, family, loaded)
  if (loaded.members.some(row => row.item.status !== 'published' || row.caseRow.usageClass !== 'measurement_reserved'
    || row.caseRow.reservedAt === undefined || row.caseRow.pilotSpaceId !== pilotSpaceId)) fail('family_quarantined')
  return parseLearnContract(learnMeasurementFamilyManifestSchema, { version: LEARN_V2_MEASUREMENT_VERSION, ...capability(family), familyId: family._id,
    revision: family.revision, equivalenceVersion: family.equivalenceVersion, equivalenceDescriptor: family.equivalenceDescriptor, status: family.status,
    coreFormCount: family.coreFormCount, members: loaded.members.map(({ item }) => ({ pins: itemPins(item, family, item.publicationValidationId!), reserve: item.reserve })) })
}

// Publication alone cannot establish that the complete family still has valid
// evidence. Use the same live inventory and pin comparison for every delivery.
export async function measurementFamilyDeliveryReason(
  ctx: QueryCtx | MutationCtx, userId: string, pins: LearnMeasurementItemPins, studyCase: Doc<'learnAssessmentCases'> | null,
) {
  try {
    const manifest = await getValidatedMeasurementFamily(ctx, userId, pins.familyId)
    const caseRow = studyCase ?? await ctx.db.get(pins.caseId)
    return manifest.members.some(member => (pins.noveltyPolicyVersion === member.pins.noveltyPolicyVersion
      || pins.noveltyPolicyVersion === caseRow?.identityPolicyVersion)
      && measurementCanonical({ ...member.pins, noveltyPolicyVersion: pins.noveltyPolicyVersion }) === measurementCanonical(pins))
      ? null : 'pins_mismatch'
  } catch (error) {
    if (!(error instanceof MeasurementValidationError) && !(error instanceof MeasurementItemBoundsError) && !(error instanceof z.ZodError)) throw error
    return error instanceof MeasurementItemBoundsError ? error.code : 'evidence_unavailable'
  }
}

export async function selectUnusedMeasurementReserve(ctx: QueryCtx, userId: string, familyId: Id<'learnMeasurementFamilies'>, excludedCaseIds: string[]) {
  const manifest = await getValidatedMeasurementFamily(ctx, userId, familyId)
  for (const member of manifest.members.filter(member => member.reserve && !excludedCaseIds.includes(member.pins.caseId))) {
    const exposures = await ctx.db.query('learnAssessmentExposures').withIndex('by_userId_and_caseId_and_serverTime', q => q.eq('userId', userId).eq('caseId', member.pins.caseId)).take(65)
    if (exposures.length <= 64 && !exposures.some(row => row.status !== 'requested_denied')) return { status: 'available' as const, pins: member.pins }
  }
  return { status: 'unavailable' as const, reasonCode: 'novel_item_unavailable' as const }
}

export function isTestOnlyMeasurementSession(session: Pick<Doc<'studySessions'>, 'assessmentPurpose' | 'assessmentOpportunityId' | 'placementKind'>) {
  return session.assessmentPurpose === 'measurement_cold' || session.assessmentPurpose === 'measurement_delayed'
    || session.assessmentPurpose === 'retained_transfer' || session.assessmentPurpose === 'calibration'
    || LEARN_MEASUREMENT_CAPABILITIES.responses && session.placementKind === 'retained_review' || session.assessmentOpportunityId !== undefined && session.assessmentPurpose !== 'independent_application'
}
export async function validatedSessionMeasurement(ctx: QueryCtx | MutationCtx, userId: string, session: Doc<'studySessions'>) {
  if (!session.assessmentOpportunityId) fail('assessment_opportunity_unavailable')
  const opportunity = await ctx.db.get(session.assessmentOpportunityId)
  if (!opportunity || opportunity.userId !== userId || opportunity.purpose.kind !== session.assessmentPurpose
    || opportunity.assessmentPins.kind !== 'measurement' || opportunity.objectiveId !== session.primaryObjectiveId
    || opportunity.contextPins.kind === 'calibration' || opportunity.contextPins.studyPlanRevisionId !== session.studyPlanRevisionId
    || opportunity.phase !== 'preparing' && opportunity.phase !== 'ready' || opportunity.evidenceStatus !== 'available' || opportunity.invalidatedAt !== undefined) fail('assessment_opportunity_unavailable')
  const pins = opportunity.assessmentPins.itemPins
  const manifest = await getValidatedMeasurementFamily(ctx, userId, pins.familyId)
  const { scope, plan } = await sessionMeasurementScope(ctx, userId, session)
  if (measurementCanonical(capability(manifest)) !== measurementCanonical(capability(opportunity))
    || measurementCanonical(capability(manifest)) !== measurementCanonical(scope)
    || opportunity.contextPins.studyPlanId !== plan.studyPlanId || opportunity.contextPins.planRevision !== plan.revision
    || opportunity.contextPins.planRecordRevision !== plan.recordRevision
    || !manifest.members.some(member => measurementCanonical(member.pins) === measurementCanonical(pins))) fail('item_pins_mismatch')
  return { kind: 'validated_item' as const, assessmentOpportunityId: opportunity._id, itemPins: pins }
}

export async function publishInstructionalSessionCases(ctx: MutationCtx, userId: string, scope: Capability | null, candidate: { blocks: Array<{ kind?: string, content: string }>, claims: Array<{ claim: string }>, assessmentRubric: unknown },
  separation?: SeparationTeaching): Promise<Id<'learnMeasurementValidations'>[]> {
  const practice = candidate.blocks.filter(block => block.kind === 'faded_example')
  const applications = candidate.blocks.filter(block => block.kind === 'independent_application')
  if (practice.some(block => applications.some(application => learnCasePromptsMatch(block.content, application.content)))) fail('instructional_case_overlap')
  const catalogs = await ctx.db.query('learnAssessmentCatalogs').withIndex('by_userId', q => q.eq('userId', userId)).take(2)
  if (catalogs.length > 1) fail('comparison_coverage_unknown')
  const ownerCatalog = catalogs[0]
  if (!ownerCatalog) return []
  const pilotSpaceId = separation && scope ? scope.learningVoidId : undefined
  const pilot = pilotSpaceId ? await ctx.db.get(pilotSpaceId) : null
  if (pilotSpaceId && pilot?.userId !== userId) fail('pins_mismatch')
  const catalog = publicationCatalog(ownerCatalog, pilot ?? undefined)
  const compared = await corpus(ctx, userId, catalog, new Set(), pilotSpaceId)
  const reservations = compared.cases.filter(row => row.usageClass === 'measurement_reserved' || row.reservedAt !== undefined)
  const texts = [
    ...candidate.blocks.map(row => row.content),
    ...candidate.claims.map(row => row.claim),
    ...(candidate.assessmentRubric !== null && candidate.assessmentRubric !== undefined
      ? [measurementCanonical(candidate.assessmentRubric)]
      : []),
  ]
  const solutions = texts.map(text => equalGroupsTeachingSolution(separation?.kind === 'session' ? separation.candidate.generatorVersion : undefined, text))
  const fingerprints = await Promise.all(texts.map((text, index) => normalizedInstructionalCaseFingerprints(text, solutions[index]!)))
  if (fingerprints.some(pin => reservations.some(row => row.scenarioFingerprint === pin.scenarioFingerprint || row.solutionFingerprint === pin.solutionFingerprint))) fail('instructional_case_reserved')
  if (reservations.length) {
    const checks = separation && await readSeparationChecks(ctx, userId, reservations)
    const decision = await measurementItemAdapters.compare({ purpose: 'instructional', content: candidate, corpus: reservations, sources: [], corpusDigest: compared.digest,
      separation: separation && checks ? { teaching: [separation], checks: checks.map(check => check.projection) } : undefined })
    if (!passed(decision) || separation && !checks) fail('instructional_holdout_unknown')
  }
  if (separation && !isPackTeaching(separation)) fail('instructional_holdout_unknown')
  if (catalog.measurementCapability?.enabled !== true) {
    if (reservations.length) fail('measurement_disabled')
    return []
  }
  if (!scope) fail('pins_mismatch')
  await requireMeasurementScope(ctx, userId, scope)
  await requireMeasurementCapability(ctx, userId)
  // Pre-validate every candidate text against the live partition before any DB mutation so a caught
  // MeasurementValidationError can never commit partial cases, validations, or catalogue advances.
  type CaseFingerprints = Awaited<ReturnType<typeof normalizedInstructionalCaseFingerprints>>
  const knownCases: Array<{
    id?: Id<'learnAssessmentCases'>
    scenarioFingerprint: string
    solutionFingerprint: string
    usageClass: Doc<'learnAssessmentCases'>['usageClass']
    reservedAt?: number
    identityValidationId?: Id<'learnMeasurementValidations'>
  }> = compared.cases.map(row => ({
    id: row._id,
    scenarioFingerprint: row.scenarioFingerprint,
    solutionFingerprint: row.solutionFingerprint,
    usageClass: row.usageClass,
    reservedAt: row.reservedAt,
    identityValidationId: row.identityValidationId,
  }))
  const planned: Array<
    | { kind: 'insert', fingerprints: CaseFingerprints }
    | { kind: 'update', caseId: Id<'learnAssessmentCases'>, fingerprints: CaseFingerprints }
  > = []
  const plannedUpdateIds = new Set<Id<'learnAssessmentCases'>>()
  let plannedInsertCount = 0
  for (let index = 0; index < texts.length; index++) {
    const fp = fingerprints[index]!
    const matches = knownCases.filter(row =>
      row.scenarioFingerprint === fp.scenarioFingerprint || row.solutionFingerprint === fp.solutionFingerprint,
    )
    if (matches.length > 1) fail('case_collision')
    const match = matches[0]
    if (match) {
      if (match.usageClass === 'measurement_reserved' || match.reservedAt !== undefined) fail('instructional_case_reserved')
      if (separation && (match.scenarioFingerprint !== fp.scenarioFingerprint || match.solutionFingerprint !== fp.solutionFingerprint)) {
        fail('instructional_case_overlap')
      }
      if (match.usageClass === 'instructional' && (!separation || match.identityValidationId)) continue
      if (match.id && !plannedUpdateIds.has(match.id)) {
        if (match.scenarioFingerprint !== fp.scenarioFingerprint || match.solutionFingerprint !== fp.solutionFingerprint) {
          fail('case_collision')
        }
        plannedUpdateIds.add(match.id)
        planned.push({ kind: 'update', caseId: match.id, fingerprints: fp })
        match.usageClass = 'instructional'
      }
      continue
    }
    plannedInsertCount += 1
    planned.push({ kind: 'insert', fingerprints: fp })
    knownCases.push({
      scenarioFingerprint: fp.scenarioFingerprint,
      solutionFingerprint: fp.solutionFingerprint,
      usageClass: 'instructional',
    })
  }
  if (compared.cases.length + plannedInsertCount > MAX_CORPUS) fail('comparison_coverage_unknown')
  if (!Number.isSafeInteger(catalog.catalogRevision + 1)) fail('comparison_coverage_unknown')

  // Atomically commit new cases, advance the publication catalogue, and bind every new novelty
  // validation + corpus digest to the committed catalogue revision.
  const shouldRebindPhaseEDelayed = pilotSpaceId === undefined
    && HAS_PHASE_E_CAPABILITIES
    && LEARN_PHASE_E_CAPABILITIES.masteryLadder
  const priorCorpusDigest = shouldRebindPhaseEDelayed
    ? await computeMeasurementCorpusDigest(catalog, compared.cases)
    : undefined
  const priorHarnessArtifactDigest = priorCorpusDigest !== undefined
    ? await measurementDigest({ policy: MEASUREMENT_NOVELTY_VERSION, corpus: priorCorpusDigest })
    : undefined
  const pendingValidations: Array<{ caseId: Id<'learnAssessmentCases'>, fingerprints: CaseFingerprints }> = []
  const committedNewCases: Array<Pick<Doc<'learnAssessmentCases'>, '_id' | 'scenarioFingerprint' | 'solutionFingerprint' | 'identityPolicyVersion' | 'usageClass' | 'reservedAt'>> = []
  for (const entry of planned) {
    if (entry.kind === 'insert') {
      const caseId = await insertCase(ctx, userId, entry.fingerprints, pilotSpaceId)
      pendingValidations.push({ caseId, fingerprints: entry.fingerprints })
      committedNewCases.push({
        _id: caseId,
        scenarioFingerprint: entry.fingerprints.scenarioFingerprint,
        solutionFingerprint: entry.fingerprints.solutionFingerprint,
        identityPolicyVersion: LEARN_ARTIFACT_CASE_IDENTITY_VERSION,
        usageClass: 'instructional',
        reservedAt: undefined,
      })
    }
    else {
      pendingValidations.push({ caseId: entry.caseId, fingerprints: entry.fingerprints })
    }
  }
  const committedRevision = await advancePublicationCatalog(ctx.db, catalog, pilotSpaceId)
  const committedCatalog = { ...catalog, catalogRevision: committedRevision }
  const committedCorpusDigest = (pendingValidations.length > 0 || shouldRebindPhaseEDelayed)
    ? await computeMeasurementCorpusDigest(committedCatalog, [
        ...compared.cases.map(row => plannedUpdateIds.has(row._id) ? { ...row, usageClass: 'instructional' as const } : row),
        ...committedNewCases,
      ])
    : undefined
  const harnessArtifactDigest = committedCorpusDigest !== undefined
    ? await measurementDigest({ policy: MEASUREMENT_NOVELTY_VERSION, corpus: committedCorpusDigest })
    : undefined
  const createdValidationIds: Id<'learnMeasurementValidations'>[] = []
  for (const { caseId, fingerprints: fp } of pendingValidations) {
    const identityValidationId = await ctx.db.insert('learnMeasurementValidations', {
      ...base(userId, scope),
      subject: { kind: 'case', caseId },
      subjectRevision: 1,
      subjectDigest: await measurementDigest(fp),
      check: 'same_case_novelty',
      decision: 'pass',
      reasonCode: 'instructional_holdout_checked',
      validatorVersion: measurementItemAdapters.version,
      validatorModel: null,
      promptVersion: MEASUREMENT_PUBLICATION_VERSION,
      harnessArtifactDigest: harnessArtifactDigest!,
      comparedCatalogRevision: committedRevision,
      corpusDigest: committedCorpusDigest!,
      coverageWatermark: committedCatalog.historyCoverageWatermark,
    })
    await ctx.db.patch(caseId, { usageClass: 'instructional', identityValidationId })
    createdValidationIds.push(identityValidationId)
  }
  if (
    shouldRebindPhaseEDelayed
    && priorCorpusDigest !== undefined
    && priorHarnessArtifactDigest !== undefined
    && committedCorpusDigest !== undefined
    && harnessArtifactDigest !== undefined
  ) {
    const readyOpportunities = await ctx.db.query('learnAssessmentOpportunities')
      .withIndex('by_userId_and_phase', q => q.eq('userId', userId).eq('phase', 'ready'))
      .take(64)
    const eligibleDelayedCaseIds = new Set<Id<'learnAssessmentCases'>>()
    for (const opp of readyOpportunities) {
      if (
        opp.purpose.kind === 'retained_transfer'
        && opp.assessmentPins.kind === 'session_application'
        && opp.deliveryGrantId === undefined
        && opp.submissionId === undefined
        && !hasStoredPilotScope(opp)
      ) {
        eligibleDelayedCaseIds.add(opp.assessmentPins.caseId)
      }
    }
    if (eligibleDelayedCaseIds.size > 0) {
      const excludeCaseIds = new Set<Id<'learnAssessmentCases'>>([
        ...plannedUpdateIds,
        ...committedNewCases.map(row => row._id),
      ])
      await rebindUnaffectedSiblingInstructionalValidations(ctx, userId, {
        priorCases: compared.cases.filter(row => eligibleDelayedCaseIds.has(row._id)),
        priorCatalog: catalog,
        priorCorpusDigest,
        priorHarnessArtifactDigest,
        committedCatalog,
        committedCorpusDigest,
        harnessArtifactDigest,
        excludeCaseIds,
        newFingerprints: planned.map(entry => entry.fingerprints),
      })
    }
  }
  return createdValidationIds
}

export type NoveltyValidationScope = {
  learningVoidId: Id<'learningVoids'>
  blueprintRevisionId: Id<'learnBlueprintRevisions'>
  blueprintRecordRevision: number
  objectiveId: Id<'learnObjectives'>
  assessmentContractVersion: string
  assessmentContractDigest: string
  depth: Doc<'learnMeasurementValidations'>['depth']
}

export async function verifyInstructionalNoveltyBinding(
  ctx: ReadCtx,
  userId: string,
  catalog: Doc<'learnAssessmentCatalogs'> | null,
  caseRow: Doc<'learnAssessmentCases'>,
  validation: Doc<'learnMeasurementValidations'>,
  scope: NoveltyValidationScope,
): Promise<{ ok: true } | { ok: false, reasonCode: 'case_novelty_validation_mismatch' | 'case_novelty_validation_stale' }> {
  const expectedSubjectDigest = await measurementDigest({
    scenarioFingerprint: caseRow.scenarioFingerprint,
    solutionFingerprint: caseRow.solutionFingerprint,
  })
  if (
    validation.reasonCode !== 'instructional_holdout_checked'
    || validation.learningVoidId !== scope.learningVoidId
    || validation.blueprintRevisionId !== scope.blueprintRevisionId
    || validation.blueprintRecordRevision !== scope.blueprintRecordRevision
    || validation.objectiveId !== scope.objectiveId
    || validation.assessmentContractVersion !== scope.assessmentContractVersion
    || validation.assessmentContractDigest !== scope.assessmentContractDigest
    || validation.depth !== scope.depth
    || validation.subjectDigest !== expectedSubjectDigest
    || validation.validatorVersion !== measurementItemAdapters.version
    || (validation.promptVersion !== MEASUREMENT_PUBLICATION_VERSION
      && validation.promptVersion !== PHASE_D_INSTRUCTIONAL_CASE_VALIDATION_PROMPT_VERSION)
  ) {
    return { ok: false, reasonCode: 'case_novelty_validation_mismatch' }
  }
  const expectedHarnessDigest = await measurementDigest({
    policy: MEASUREMENT_NOVELTY_VERSION,
    corpus: validation.corpusDigest,
  })
  if (validation.harnessArtifactDigest !== expectedHarnessDigest) {
    return { ok: false, reasonCode: 'case_novelty_validation_stale' }
  }
  if (!catalog) {
    return { ok: false, reasonCode: 'case_novelty_validation_stale' }
  }
  const liveCorpus = await readMeasurementCorpusDigestForCatalog(ctx, userId, catalog, caseRow.pilotSpaceId)
  if (liveCorpus.status !== 'ok' || validation.corpusDigest !== liveCorpus.digest) {
    return { ok: false, reasonCode: 'case_novelty_validation_stale' }
  }
  return { ok: true }
}

/**
 * Safely rebinds sibling instructional novelty validations that were genuinely current
 * immediately before a publication and have zero fingerprint overlap with the newly
 * published case(s). Never launders already-stale, tampered, or colliding proofs.
 */
export async function rebindUnaffectedSiblingInstructionalValidations(
  ctx: MutationCtx,
  userId: string,
  args: {
    priorCases: readonly Doc<'learnAssessmentCases'>[]
    priorCatalog: Pick<Doc<'learnAssessmentCatalogs'>, 'catalogRevision' | 'historyCoverageWatermark'>
    priorCorpusDigest: string
    priorHarnessArtifactDigest: string
    committedCatalog: Pick<Doc<'learnAssessmentCatalogs'>, 'catalogRevision' | 'historyCoverageWatermark'>
    committedCorpusDigest: string
    harnessArtifactDigest: string
    excludeCaseIds: ReadonlySet<Id<'learnAssessmentCases'>>
    newFingerprints: readonly { scenarioFingerprint: string, solutionFingerprint: string }[]
  },
) {
  if (!args.priorCases.length) return
  for (const existingCase of args.priorCases) {
    if (
      args.excludeCaseIds.has(existingCase._id)
      || existingCase.usageClass !== 'instructional'
      || existingCase.reservedAt !== undefined
      || !existingCase.identityValidationId
    ) {
      continue
    }
    const collidesWithNew = args.newFingerprints.some(fp =>
      fp.scenarioFingerprint === existingCase.scenarioFingerprint
      || fp.solutionFingerprint === existingCase.solutionFingerprint,
    )
    if (collidesWithNew) continue
    const validation = await ctx.db.get(existingCase.identityValidationId)
    if (
      !validation
      || validation.userId !== userId
      || validation.evidenceStatus !== 'available'
      || validation.invalidatedAt !== undefined
      || validation.subject.kind !== 'case'
      || validation.subject.caseId !== existingCase._id
      || validation.check !== 'same_case_novelty'
      || validation.decision !== 'pass'
      || validation.reasonCode !== 'instructional_holdout_checked'
      || validation.comparedCatalogRevision !== args.priorCatalog.catalogRevision
      || validation.coverageWatermark !== args.priorCatalog.historyCoverageWatermark
      || validation.corpusDigest !== args.priorCorpusDigest
      || validation.harnessArtifactDigest !== args.priorHarnessArtifactDigest
    ) {
      continue
    }
    await ctx.db.patch(validation._id, {
      comparedCatalogRevision: args.committedCatalog.catalogRevision,
      corpusDigest: args.committedCorpusDigest,
      harnessArtifactDigest: args.harnessArtifactDigest,
      coverageWatermark: args.committedCatalog.historyCoverageWatermark,
    })
  }
}

export async function rebindInstructionalNoveltyValidations(
  ctx: MutationCtx,
  userId: string,
  validationIds: readonly Id<'learnMeasurementValidations'>[],
  pilotSpaceId?: Id<'learningVoids'>,
) {
  if (!validationIds.length) return
  const ownerCatalog = await requireMeasurementCapability(ctx, userId)
  const pilot = pilotSpaceId ? await ctx.db.get(pilotSpaceId) : null
  if (pilotSpaceId && pilot?.userId !== userId) fail('pins_mismatch')
  const committedCatalog = publicationCatalog(ownerCatalog, pilot ?? undefined)
  const liveCorpus = await readMeasurementCorpusDigestForCatalog(ctx, userId, committedCatalog, pilotSpaceId)
  if (liveCorpus.status !== 'ok') fail('comparison_coverage_unknown')
  const harnessArtifactDigest = await measurementDigest({ policy: MEASUREMENT_NOVELTY_VERSION, corpus: liveCorpus.digest })
  for (const validationId of validationIds) {
    const validation = await ctx.db.get(validationId)
    if (
      !validation
      || validation.userId !== userId
      || validation.evidenceStatus !== 'available'
      || validation.invalidatedAt !== undefined
      || validation.subject.kind !== 'case'
      || validation.check !== 'same_case_novelty'
      || validation.reasonCode !== 'instructional_holdout_checked'
    ) {
      fail('pins_mismatch')
    }
    await ctx.db.patch(validationId, {
      comparedCatalogRevision: committedCatalog.catalogRevision,
      corpusDigest: liveCorpus.digest,
      harnessArtifactDigest,
      coverageWatermark: committedCatalog.historyCoverageWatermark,
    })
  }
}
