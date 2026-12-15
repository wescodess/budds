import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import { LEARN_ARTIFACT_CASE_IDENTITY_VERSION } from '../../shared/learn-v2-artifact-lineage'
import { normalizeLearnCasePrompt } from '../../shared/learn-v2-case-prompt'
import { LEARN_MEASUREMENT_STORAGE_VERSION } from '../../shared/learn-v2-measurement-storage-manifest'
import { learnMeasurementSupportSchema, measurementPromptDigestPayload } from '../../shared/learn-v2-measurement'
import { LearnInputValidationError } from '../../shared/learn-v2-errors'
import {
  LEARN_V2_ENTAILMENT_VERIFIER_VERSION, LEARN_V2_SESSION_CONTENT_VERSION, validateLearnV2SessionContentCandidate,
} from '../../shared/learn-v2-session-content'
import { EQUAL_GROUPS_RENDERER, EQUAL_GROUPS_SOURCE, isEqualGroupsRenderer } from './learnV2EqualGroupsPack'
import { canonicalPrivacyJson, privacyDigest } from './learnV2ResponsePrivacy'
import { pilotMarkerForOwner, readPilotSpace } from './learnV2PilotBoundary'
import { isPackCheck, SEPARATION_LIMITS, SEPARATION_POLICY, type SeparationCheck, type SeparationSource, type SeparationTeaching } from './learnV2SeparationPolicy'
import { setPilotExportFlag } from './learnV2PersonalExportCollections'

type ReadCtx = Pick<QueryCtx, 'db'>
type Case = Doc<'learnAssessmentCases'>
type Catalogue = Doc<'learnAssessmentCatalogs'>
type Proof = Doc<'learnSeparationProofs'>
type TeachingPins = Proof['teaching']
type CheckPins = Proof['check']
type StagedCheckPins = Pick<CheckPins, 'itemId' | 'itemRevision' | 'familyId' | 'familyRevision'> & { generationJobId: Id<'learnJobs'> }
export type SeparationCheckEvidence = { caseRow: Case, pins: CheckPins, projection: SeparationCheck, familyMemberCount: number }
export type SeparationTeachingEvidence = { pins: TeachingPins, projection: SeparationTeaching }
export class SeparationUnavailable extends Error {
  constructor() { super('comparison_coverage_unknown') }
}
export function requireSeparation<T>(value: T | null | undefined | false): T {
  if (value === null || value === undefined || value === false) throw new SeparationUnavailable()
  return value
}

export async function readSeparationSource(ctx: ReadCtx, userId: string, snapshotId: Id<'learnSourceSnapshots'>) {
  if (process.env.NODE_ENV !== 'test') return null
  const snapshot = await ctx.db.get(snapshotId)
  if (!snapshot || snapshot.userId !== userId || snapshot.status !== 'user_accepted' || snapshot.effectiveStatus !== 'user_accepted'
    || snapshot.rightsStatus !== 'permitted' || snapshot.conflictStatus !== 'clear' || snapshot.evidencePurgedAt !== undefined
    || snapshot.sourceRevision !== EQUAL_GROUPS_SOURCE.revision || snapshot.revision !== 1 || snapshot.recordRevision !== 1
    || snapshot.objectKey !== undefined || snapshot.filename !== undefined || snapshot.publicLocator !== undefined || snapshot.privateLocator !== undefined) return null
  const identity = await ctx.db.get(snapshot.sourceIdentityId)
  if (!identity || identity.userId !== userId || identity.learningVoidId !== snapshot.learningVoidId
    || identity.origin !== EQUAL_GROUPS_SOURCE.origin || identity.externalKey !== EQUAL_GROUPS_SOURCE.externalKey
    || identity.folderDocumentId !== undefined || identity.tombstonedAt !== undefined || identity.title !== undefined
    || identity.canonicalUrl !== undefined || identity.publicLocator !== undefined || identity.privateLocator !== undefined) return null
  const latest = await ctx.db.query('learnSourceSnapshots').withIndex('by_userId_and_sourceIdentityId_and_revision', q =>
    q.eq('userId', userId).eq('sourceIdentityId', identity._id)).order('desc').take(2)
  if (latest.length !== 1 || latest[0]!._id !== snapshotId) return null
  const excerpts = await ctx.db.query('learnSourceExcerpts').withIndex('by_userId_and_sourceSnapshotId', q =>
    q.eq('userId', userId).eq('sourceSnapshotId', snapshotId)).take(2)
  const excerpt = excerpts[0]
  if (excerpts.length !== 1 || !excerpt?.excerpt || excerpt.rightsStatus !== 'permitted'
    || excerpt.evidencePurgedAt !== undefined || excerpt.privateLocator !== undefined
    || excerpt.excerpt.length > SEPARATION_LIMITS.textBytes || excerpt.locator.length > SEPARATION_LIMITS.textBytes
    || snapshot.contentHash !== await privacyDigest(excerpt.excerpt)) return null
  const projection: SeparationSource = { snapshotId, excerptId: excerpt._id, revision: snapshot.revision, recordRevision: snapshot.recordRevision,
    sourceRevision: snapshot.sourceRevision, contentHash: snapshot.contentHash, text: excerpt.excerpt, locator: excerpt.locator }
  return { projection, snapshot, excerpt }
}

export async function readSeparationSession(ctx: ReadCtx, userId: string, content: Doc<'sessionContent'>) {
  if (content.userId !== userId || content.status !== 'published' || content.generatorVersion !== EQUAL_GROUPS_RENDERER
    || !content.candidateDigest || !content.assessmentRubricSnapshot || content.assessmentRubricSnapshot.length > SEPARATION_LIMITS.textBytes
    || content.assessmentOpportunityId !== undefined || content.assessmentPurpose && content.assessmentPurpose !== 'independent_application') return null
  const pilot = content.pilotSpaceId && await readPilotSpace(ctx, userId, content.pilotSpaceId)
  const plan = content.studyPlanRevisionId && await ctx.db.get(content.studyPlanRevisionId)
  if (!pilot || !plan || plan.userId !== userId || plan.learningVoidId !== pilot.space._id || content.objectiveId !== pilot.objectiveId) return null
  const blocks = await ctx.db.query('sessionContentBlocks').withIndex('by_userId_and_sessionContentId_and_order', q =>
    q.eq('userId', userId).eq('sessionContentId', content._id)).take(11)
  const claims = await ctx.db.query('sessionContentClaims').withIndex('by_userId_and_sessionContentId_and_order', q =>
    q.eq('userId', userId).eq('sessionContentId', content._id)).take(2)
  if (blocks.length !== 10 || blocks.some(block => !block.content || block.content.length > SEPARATION_LIMITS.textBytes
    || !block.claimOrdersJson || block.claimOrdersJson.length > 64) || claims.length !== 1) return null
  const claim = claims[0]!
  const supports = await ctx.db.query('learnClaimSupports').withIndex('by_userId_and_sessionContentClaimId', q =>
    q.eq('userId', userId).eq('sessionContentClaimId', claim._id)).take(2)
  const support = supports[0]
  if (supports.length !== 1 || !support?.sourceExcerptId || !support.sourceSnapshotId || support.conflictStatus !== 'clear'
    || support.entailment !== 'entailed' || support.evidenceStatus !== 'evidence_available'
    || support.verifierVersion !== LEARN_V2_ENTAILMENT_VERIFIER_VERSION || (support.confidence ?? 0) < 0.8
    || support.confidence !== claim.confidence || claim.verifierVersion !== support.verifierVersion) return null
  const source = await readSeparationSource(ctx, userId, support.sourceSnapshotId)
  if (!source || source.excerpt._id !== support.sourceExcerptId || source.snapshot.learningVoidId !== pilot.space._id) return null
  let candidate
  try {
    candidate = validateLearnV2SessionContentCandidate({
      version: LEARN_V2_SESSION_CONTENT_VERSION, generatorVersion: content.generatorVersion,
      assessmentRubric: JSON.parse(content.assessmentRubricSnapshot),
      blocks: blocks.map(block => ({ order: block.order, kind: block.kind, content: block.content, claimOrders: JSON.parse(block.claimOrdersJson!) })),
      claims: [{ order: claim.order, claim: claim.claim, supportSourceSnapshotIds: [source.snapshot._id] }],
    }, [source.snapshot._id])
  } catch (error) {
    if (error instanceof SyntaxError || error instanceof LearnInputValidationError) return null
    throw error
  }
  const projection: SeparationTeaching = { kind: 'session', origin: 'original', candidate, sources: [source.projection] }
  return { content, blocks, projection, source }
}

function available(row: { userId: string, evidenceStatus: string, invalidatedAt?: number }, userId: string) {
  return row.userId === userId && row.evidenceStatus === 'available' && row.invalidatedAt === undefined
}

async function publishedSeparationItem(ctx: ReadCtx, userId: string, caseId: Id<'learnAssessmentCases'>) {
  const rows = await ctx.db.query('learnMeasurementItems').withIndex('by_userId_and_caseId_and_status', q =>
    q.eq('userId', userId).eq('caseId', caseId).eq('status', 'published')).take(2)
  return rows.length === 1 ? rows[0]! : null
}

export async function readSeparationCheck(ctx: ReadCtx, userId: string, caseRow: Case, staged?: StagedCheckPins) {
  if (caseRow.userId !== userId || caseRow.identityPolicyVersion !== LEARN_ARTIFACT_CASE_IDENTITY_VERSION
    || !staged && (caseRow.usageClass !== 'measurement_reserved' || caseRow.reservedAt === undefined)) return null
  const item = staged ? await ctx.db.get(staged.itemId) : await publishedSeparationItem(ctx, userId, caseRow._id)
  if (!item?.prompt || !item.scoringSpecId || !isEqualGroupsRenderer(item.generatorVersion) || !available(item, userId) || item.caseId !== caseRow._id) return null
  if (staged && (!['candidate', 'quarantined'].includes(item.status) || item.familyId !== staged.familyId
    || item.familyRevision !== staged.familyRevision || item.revision !== staged.itemRevision || item.generationJobId !== staged.generationJobId)) return null
  const family = await ctx.db.get(item.familyId)
  const spec = await ctx.db.get(item.scoringSpecId)
  const pilot = await readPilotSpace(ctx, userId, item.learningVoidId)
  if (pilot?.objectiveId !== item.objectiveId || caseRow.pilotSpaceId !== item.learningVoidId) return null
  if (!family || family.pilotSpaceId !== caseRow.pilotSpaceId || !spec?.payload || !spec.referenceSolution || !spec.derivation || !available(family, userId) || !available(spec, userId)
    || family.coreFormCount !== 3 || family.totalFormCount < 3 || family.totalFormCount > SEPARATION_LIMITS.checks
    || family.pilotReserve !== (family.totalFormCount === 4)
    || family.revision !== item.familyRevision || spec.revision !== item.scoringSpecRevision || spec.itemId !== item._id
    || [family, spec].some(row => row.learningVoidId !== item.learningVoidId || row.blueprintRevisionId !== item.blueprintRevisionId
      || row.blueprintRecordRevision !== item.blueprintRecordRevision || row.objectiveId !== item.objectiveId
      || row.assessmentContractVersion !== item.assessmentContractVersion || row.assessmentContractDigest !== item.assessmentContractDigest)
    || (staged ? family.status !== 'quarantined' : !['provisional_equivalent', 'empirically_supported'].includes(family.status))) return null
  if (!staged) {
    const familyValidation = family.validationId && await ctx.db.get(family.validationId)
    const itemValidation = item.publicationValidationId && await ctx.db.get(item.publicationValidationId)
    const caseValidation = caseRow.identityValidationId && await ctx.db.get(caseRow.identityValidationId)
    if (!familyValidation || !itemValidation || !caseValidation
      || familyValidation.subject.kind !== 'family' || familyValidation.subject.familyId !== family._id || familyValidation.check !== 'comparable_forms'
      || itemValidation.subject.kind !== 'item' || itemValidation.subject.itemId !== item._id || itemValidation.check !== 'publication'
      || caseValidation.subject.kind !== 'case' || caseValidation.subject.caseId !== caseRow._id || caseValidation.check !== 'same_case_novelty'
      || [familyValidation, itemValidation, caseValidation].some(row => !available(row, userId) || row.decision !== 'pass'
        || row.subjectRevision !== family.revision || row.subjectDigest !== familyValidation.subjectDigest
        || row.harnessArtifactDigest !== family.validationArtifactDigest || row.comparedCatalogRevision !== familyValidation.comparedCatalogRevision
        || row.corpusDigest !== familyValidation.corpusDigest || row.coverageWatermark !== familyValidation.coverageWatermark
        || row.validatorVersion !== familyValidation.validatorVersion)) return null
  }
  const claims = await ctx.db.query('learnMeasurementClaims').withIndex('by_userId_and_itemId_and_order', q =>
    q.eq('userId', userId).eq('itemId', item._id)).take(4)
  if (claims.length !== 3) return null
  const claimManifest = []
  let source: Awaited<ReturnType<typeof readSeparationSource>> = null
  for (const claim of claims) {
    if (!claim.claim || !available(claim, userId) || claim.scoringSpecId !== spec._id || await privacyDigest(claim.claim) !== claim.claimDigest) return null
    const supports = await ctx.db.query('learnMeasurementSupports').withIndex('by_userId_and_claimId', q =>
      q.eq('userId', userId).eq('claimId', claim._id)).take(2)
    const support = supports[0]
    if (supports.length !== 1 || !support || !available(support, userId) || support.itemId !== item._id || support.scoringSpecId !== spec._id) return null
    source ??= await readSeparationSource(ctx, userId, support.sourceSnapshotId)
    if (!source || source.snapshot.learningVoidId !== item.learningVoidId || support.sourceSnapshotId !== source.snapshot._id
      || support.sourceSnapshotRevision !== source.snapshot.revision || support.sourceRecordRevision !== source.snapshot.recordRevision
      || support.sourceContentHash !== source.snapshot.contentHash || support.sourceRevision !== source.snapshot.sourceRevision
      || support.sourceExcerptId !== source.excerpt._id || support.excerptDigest !== await privacyDigest(source.projection.text)
      || support.locatorDigest !== await privacyDigest(source.projection.locator)) return null
    const { _id, _creationTime, userId: _owner, createdAt, storageVersion, learningVoidId, blueprintRevisionId,
      blueprintRecordRevision, objectiveId, assessmentContractVersion, assessmentContractDigest, depth, evidenceStatus,
      itemId, scoringSpecId, claimId, invalidatedAt, pilotScoped: _pilotScoped, ...fields } = support
    const parsed = learnMeasurementSupportSchema.safeParse(fields)
    if (!parsed.success) return null
    const { supportDigest, ...pin } = parsed.data
    if (supportDigest !== await privacyDigest(pin)) return null
    claimManifest.push({ order: claim.order, part: claim.part, claim: claim.claim, claimDigest: claim.claimDigest, revision: claim.revision, supports: [parsed.data] })
  }
  if (!source) return null
  const link = await ctx.db.query('learnObjectiveSources').withIndex('by_userId_and_objectiveId_and_sourceSnapshotId', q =>
    q.eq('userId', userId).eq('objectiveId', item.objectiveId).eq('sourceSnapshotId', source!.snapshot._id)).take(2)
  const declaredStimulus = item.declaredStimulus ?? null
  const caseFingerprint = async (text: string) => (await privacyDigest({ version: LEARN_ARTIFACT_CASE_IDENTITY_VERSION, text: normalizeLearnCasePrompt(text) })).slice(7)
  if (link.length !== 1 || link[0]!.coverage === 'gap'
    || item.promptDigest !== await privacyDigest(measurementPromptDigestPayload({
      prompt: item.prompt, declaredStimulus, responseSpec: item.responseSpec,
      ...(item.deliveredOptions === undefined ? {} : { deliveredOptions: item.deliveredOptions }),
    }))
    || item.scoringSpecDigest !== spec.digest || spec.digest !== await privacyDigest({
      payload: spec.payload, referenceSolution: spec.referenceSolution, derivation: spec.derivation, scoringBinding: spec.scoringBinding })
    || item.supportManifestDigest !== await privacyDigest(claimManifest)
    || caseRow.scenarioFingerprint !== await caseFingerprint(item.prompt) || caseRow.solutionFingerprint !== await caseFingerprint(spec.referenceSolution)) return null
  const projection: SeparationCheck = { rendererVersion: item.generatorVersion, formLabel: item.formLabel, reserve: item.reserve,
    prompt: item.prompt, declaredStimulus, responseSpec: item.responseSpec, privateScoring: spec.payload,
    referenceSolution: spec.referenceSolution, derivation: spec.derivation, scoringBinding: spec.scoringBinding,
    source: source.projection, claims: claimManifest.map(({ claimDigest: _digest, supports: _supports, ...claim }) => claim) }
  if (!isPackCheck(projection)) return null
  const pins: CheckPins = {
    caseId: caseRow._id, familyId: family._id, familyRevision: family.revision, itemId: item._id, itemRevision: item.revision,
    scoringSpecId: spec._id, scoringSpecRevision: spec.revision, promptDigest: item.promptDigest, scoringDigest: item.scoringSpecDigest,
    supportManifestDigest: item.supportManifestDigest, sourceDigest: await privacyDigest(source.projection), rendererVersion: item.generatorVersion,
    ...(item.publicationValidationId ? { publicationValidationId: item.publicationValidationId } : {}),
  }
  return { caseRow, pins, projection, familyMemberCount: family.totalFormCount } satisfies SeparationCheckEvidence
}

async function readSeparationInventory(ctx: ReadCtx, userId: string, rows: readonly { caseRow: Case, staged?: StagedCheckPins }[]) {
  if (rows.length > SEPARATION_LIMITS.checks) return null
  const checks: SeparationCheckEvidence[] = []
  for (const { caseRow, staged } of rows) {
    const check = await readSeparationCheck(ctx, userId, caseRow, staged)
    if (!check) return null
    checks.push(check)
  }
  if (checks.length && (checks.some(check => check.pins.familyId !== checks[0]!.pins.familyId || check.familyMemberCount !== checks.length)
    || checks.map(check => check.projection.formLabel).sort().join('') !== 'ABCD'.slice(0, checks.length))) return null
  return checks
}

export async function readSeparationChecks(ctx: ReadCtx, userId: string, cases: readonly Case[]) {
  return readSeparationInventory(ctx, userId, cases.map(caseRow => ({ caseRow })))
}

export async function readPilotSeparationChecks(ctx: ReadCtx, userId: string, pilotSpaceId: Id<'learningVoids'>) {
  const [marked, timestamped] = await Promise.all([
    ctx.db.query('learnAssessmentCases').withIndex('by_userId_and_pilotSpaceId_and_usageClass', q =>
      q.eq('userId', userId).eq('pilotSpaceId', pilotSpaceId).eq('usageClass', 'measurement_reserved')).take(SEPARATION_LIMITS.checks + 1),
    ctx.db.query('learnAssessmentCases').withIndex('by_userId_and_pilotSpaceId_and_reservedAt', q =>
      q.eq('userId', userId).eq('pilotSpaceId', pilotSpaceId).gt('reservedAt', undefined)).take(SEPARATION_LIMITS.checks + 1),
  ])
  const rows = [...new Map([...marked, ...timestamped].map(row => [row._id, row])).values()]
  if (rows.length > SEPARATION_LIMITS.checks) return 'incomplete' as const
  return readSeparationChecks(ctx, userId, rows)
}

export async function readStagedSeparationChecks(ctx: ReadCtx, family: Doc<'learnMeasurementFamilies'>, generationJobId: Id<'learnJobs'>,
  members: readonly { item: Doc<'learnMeasurementItems'>, caseRow: Case }[]) {
  return readSeparationInventory(ctx, family.userId, members.map(({ item, caseRow }) => ({ caseRow, staged: {
    familyId: family._id, familyRevision: family.revision, itemId: item._id, itemRevision: item.revision, generationJobId,
  } })))
}

export async function separationTeachingPins(lineage: Doc<'learnArtifactLineages'>, projection: SeparationTeaching): Promise<TeachingPins> {
  return { lineageId: lineage._id, artifactId: lineage.artifact.id, artifactRevision: lineage.revision,
    payloadDigest: lineage.payloadDigest, lineageManifestDigest: lineage.manifestDigest,
    teachingInventoryDigest: await privacyDigest(projection), sourceManifestDigest: await privacyDigest(projection.sources) }
}

export async function writeSeparationProofs(ctx: Pick<MutationCtx, 'db'>, catalog: Catalogue, pilotSpaceId: Id<'learningVoids'>, teaching: SeparationTeachingEvidence[], checks: SeparationCheckEvidence[]) {
  if (!teaching.length || !checks.length) return
  if (teaching.length > SEPARATION_LIMITS.lineages || checks.length > SEPARATION_LIMITS.checks) throw new SeparationUnavailable()
  const teachingPins = teaching.map(entry => entry.pins).sort((a, b) => a.lineageId.localeCompare(b.lineageId))
  const checkPins = checks.map(entry => entry.pins).sort((a, b) => a.itemId.localeCompare(b.itemId))
  const inventoryDigest = await privacyDigest({ teaching: teachingPins, checks: checkPins })
  const inventory = { digest: inventoryDigest, lineages: teachingPins.map(pin => pin.lineageId), items: checkPins.map(pin => pin.itemId) }
  const pending: Array<{ teaching: TeachingPins, check: CheckPins }> = []
  for (const teaching of teachingPins) {
    for (const check of checkPins) {
      const prior = await ctx.db.query('learnSeparationProofs').withIndex('by_userId_and_teaching_lineageId_and_check_itemId', q =>
        q.eq('userId', catalog.userId).eq('teaching.lineageId', teaching.lineageId).eq('check.itemId', check.itemId)).take(2)
      if (prior.length) {
        if (prior.length !== 1 || !separationProofMatches(prior[0]!, catalog, pilotSpaceId, teaching, check)) throw new SeparationUnavailable()
        continue
      }
      pending.push({ teaching, check })
    }
  }
  for (const pair of pending) await ctx.db.insert('learnSeparationProofs', {
    userId: catalog.userId, createdAt: Date.now(), storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
    pilotSpaceId, decision: 'pass', coverage: 'complete', policy: SEPARATION_POLICY, ...pair, inventory,
    catalogRevision: catalog.catalogRevision, instrumentationEpoch: catalog.instrumentationEpoch,
    historyBasisVersion: catalog.historyBasisVersion, coverageWatermark: catalog.historyCoverageWatermark,
  })
  if (pending.length) await setPilotExportFlag(ctx, catalog.userId, 'learnSeparationProofs', true)
}

export function separationProofMatches(row: Proof, catalog: Catalogue, pilotSpaceId: Id<'learningVoids'>, teaching: TeachingPins, check: CheckPins) {
  return row.pilotSpaceId === pilotSpaceId && row.withdrawnAt === undefined && row.decision === 'pass' && row.coverage === 'complete' && row.userId === catalog.userId && row.catalogRevision <= catalog.catalogRevision
    && catalog.measurementCapability?.enabled === true && catalog.historyCompleteness === 'prospective_complete'
    && row.instrumentationEpoch === catalog.instrumentationEpoch && row.historyBasisVersion === catalog.historyBasisVersion
    && row.coverageWatermark === catalog.historyCoverageWatermark && canonicalPrivacyJson(row.policy) === canonicalPrivacyJson(SEPARATION_POLICY)
    && canonicalPrivacyJson(row.teaching) === canonicalPrivacyJson(teaching) && canonicalPrivacyJson(row.check) === canonicalPrivacyJson(check)
    && /^sha256:[0-9a-f]{64}$/u.test(row.inventory.digest)
    && row.inventory.lineages.length <= SEPARATION_LIMITS.lineages && row.inventory.lineages.includes(teaching.lineageId)
    && row.inventory.items.length <= SEPARATION_LIMITS.checks && row.inventory.items.includes(check.itemId)
    && new Set(row.inventory.lineages).size === row.inventory.lineages.length && new Set(row.inventory.items).size === row.inventory.items.length
}

export async function pilotEvidenceWithdrawnAt(ctx: ReadCtx, userId: string, pilotSpaceId: Id<'learningVoids'>,
  marker?: Pick<Doc<'learnPilotFolderTombstones'>, 'evidenceWithdrawnAt'>) {
  const scope = marker ?? await pilotMarkerForOwner(ctx, userId, { learningVoidId: pilotSpaceId })
  if (scope?.evidenceWithdrawnAt !== undefined) return scope.evidenceWithdrawnAt
  const proof = await ctx.db.query('learnSeparationProofs').withIndex('by_userId_and_pilotSpaceId_and_withdrawnAt', q =>
    q.eq('userId', userId).eq('pilotSpaceId', pilotSpaceId).gt('withdrawnAt', undefined)).first()
  return proof?.withdrawnAt
}

export async function hasRevokedPilotEvidence(ctx: ReadCtx, userId: string, pilotSpaceId: Id<'learningVoids'>,
  marker?: Pick<Doc<'learnPilotFolderTombstones'>, 'evidenceWithdrawnAt'>) {
  return await pilotEvidenceWithdrawnAt(ctx, userId, pilotSpaceId, marker) !== undefined
}

export function pilotWithdrawalAffectsWindow(window: { openAt: number, closeAt: number }, withdrawnAt: number | undefined, cutoff: number) {
  if (withdrawnAt === undefined) return false
  const effectiveAt = Math.max(window.openAt, withdrawnAt)
  return effectiveAt < window.closeAt && effectiveAt <= cutoff
}
