import { computed, readonly, ref, shallowRef, toValue, watch, type MaybeRefOrGetter } from 'vue'
import {
  BUDDS_CREATOR_TRACK_SCHEMA_VERSION, CREATOR_TRACK_DISCIPLINES, CREATOR_TRACK_LIMITS, CREATOR_TRACK_PENDING_EVIDENCE_DIGEST,
  CREATOR_TRACK_WITHDRAWAL_AUTHORITY_UNAVAILABLE_NOTICE, CREATOR_TRACK_WITHDRAWN_SUPPRESSED_TITLE, CREATOR_TRACK_WITHDRAWN_SUPPRESSION_NOTICE,
  HAS_M5_CREATOR_TRACK_CAPABILITIES, LEARN_M5_CREATOR_TRACK_CAPABILITIES, buildWithdrawnCanonicalUrlIndex, canonicalizeCreatorTrackJson,
  creatorTrackDraftSchema, creatorTrackManifestSchema, deriveForkedTrackDraft, detectCreatorTrackStandard20Violation, evaluateCreatorTrackEnrollment,
  evaluateForkTreeWithdrawalCascade, isCanonicalSourceUrlWithdrawn, normalizeCanonicalSourceUrl, projectPublicCreatorTrack, publishCreatorTrackDraft,
  sha256CreatorTrackHex, validatePublishedCreatorTrackRevision, verifyCreatorTrackSourceRights, type CanonicalWithdrawalAuthority,
  type CreatorTrackDiscipline, type CreatorTrackDraft, type CreatorTrackEnrollmentResult,
  type CreatorTrackPurchaseEntitlement, type CreatorTrackRightsVerificationResult, type CreatorTrackStandard20Violation,
  type NormalizedWithdrawnUrlIndex, type PublicCreatorTrackProjection, type PublishedCreatorTrackRevision,
} from '#shared/learn-m5-creator-tracks'

export function expandSuppressedDescendantTrackIds(revisions: readonly unknown[], seedIds: ReadonlySet<string>): Set<string> {
  const expanded = new Set<string>(seedIds); if (expanded.size === 0 || revisions.length === 0) return expanded
  for (let changed = true; changed;) {
    changed = false
    for (const raw of revisions) {
      const rec = raw && typeof raw === 'object' ? raw as { readonly trackId?: unknown; readonly forkLineage?: { readonly rootTrackId?: unknown; readonly parentTrackId?: unknown; readonly ancestorTrackIds?: unknown } | null } : null
      const id = typeof rec?.trackId === 'string' ? rec.trackId : null; const lin = rec?.forkLineage
      if (id && !expanded.has(id) && lin && typeof lin === 'object' && ((typeof lin.parentTrackId === 'string' && expanded.has(lin.parentTrackId)) || (typeof lin.rootTrackId === 'string' && expanded.has(lin.rootTrackId)) || (Array.isArray(lin.ancestorTrackIds) && lin.ancestorTrackIds.some(a => typeof a === 'string' && expanded.has(a))))) { expanded.add(id); changed = true }
    }
  }
  return expanded
}
export const CREATOR_TRACK_MODES = Object.freeze(['catalog', 'authoring', 'publish_review'] as const)
export type CreatorTrackMode = typeof CREATOR_TRACK_MODES[number]
export type CreatorTrackLifecycle = 'disabled' | 'unavailable' | 'withdrawn_suppressed' | 'empty' | 'pending_access' | 'ready'
export type CreatorTrackUnavailableReason = 'withdrawal_authority_unavailable' | 'disclosure_rejected' | 'invalid_envelope'
export interface CreatorTrackCapabilityFlags { readonly openTrackSchema: boolean; readonly trackForkAndPublish: boolean; readonly paidCreatorCommerce: boolean }
export interface CreatorTrackIdentity { readonly displayName: string; readonly handle: string; readonly workspaceRef: string }
export interface CreatorTrackDraftPatch { readonly title?: string; readonly subtitle?: string; readonly summary?: string; readonly estimatedWeeks?: number; readonly weeklyMinutes?: number; readonly minimumDayMinutes?: number; readonly sourceUrl?: string }
export interface CreatorTrackEnrollEvent { readonly trackId: string; readonly revisionId: string; readonly revisionNumber: number; readonly enrollment: CreatorTrackEnrollmentResult; readonly epoch: number }
export interface CreatorTrackForkEvent { readonly parentTrackId: string; readonly parentRevisionId: string; readonly draft: CreatorTrackDraft; readonly epoch: number }
export interface CreatorTrackPublishEvent { readonly revision: PublishedCreatorTrackRevision; readonly projection: PublicCreatorTrackProjection; readonly epoch: number }

export interface CreatorTrackLiveSyncState { readonly authoritative: true; readonly generation: number; readonly suppressedState?: { readonly suppressed: true; readonly trackId?: string | null; readonly source: 'selected_track' | 'active_draft'; readonly withdrawnSourceCount: number; readonly inheritedWithdrawalTriggered: boolean; readonly suppressionTitle: typeof CREATOR_TRACK_WITHDRAWN_SUPPRESSED_TITLE; readonly suppressionNotice: string } | null; readonly suppressedTrackIds?: readonly string[]; readonly mutationRefusal?: { readonly reason: string; readonly detail: string | null } | null }
export interface UseLearnM5CreatorTracksOptions {
  readonly enabled: MaybeRefOrGetter<boolean>; readonly checkingAccess: MaybeRefOrGetter<boolean>
  readonly capabilities?: MaybeRefOrGetter<Partial<CreatorTrackCapabilityFlags> | null | undefined>; readonly publishedRevisions?: MaybeRefOrGetter<readonly unknown[] | null | undefined>
  readonly draft?: MaybeRefOrGetter<unknown>; readonly withdrawalAuthority?: MaybeRefOrGetter<CanonicalWithdrawalAuthority | null | undefined>
  readonly withdrawnCanonicalUrls?: MaybeRefOrGetter<ReadonlySet<string> | ReadonlyArray<string> | null | undefined>; readonly enrolledTrackIds?: MaybeRefOrGetter<readonly string[] | null | undefined>
  readonly purchaseEntitlements?: MaybeRefOrGetter<Readonly<Record<string, CreatorTrackPurchaseEntitlement | null | undefined>> | null | undefined>; readonly billingServiceAvailable?: MaybeRefOrGetter<boolean | undefined>
  readonly creatorIdentity?: MaybeRefOrGetter<CreatorTrackIdentity | null | undefined>; readonly initialMode?: CreatorTrackMode; readonly nowMs?: MaybeRefOrGetter<number | undefined>; readonly liveSync?: MaybeRefOrGetter<CreatorTrackLiveSyncState | null | undefined>
  readonly onModeChange?: (mode: CreatorTrackMode) => void; readonly onEnroll?: (payload: CreatorTrackEnrollEvent) => void; readonly onFork?: (payload: CreatorTrackForkEvent) => void
  readonly onPublish?: (payload: CreatorTrackPublishEvent) => void; readonly onReplaceWithdrawn?: (payload: { readonly epoch: number }) => void; readonly onDraftChange?: (draft: CreatorTrackDraft) => void
}

export const CREATOR_TRACK_DISCIPLINE_LABELS: Readonly<Record<CreatorTrackDiscipline, string>> = Object.freeze({
  computer_science: 'Computer Science', software_engineering: 'Software Engineering', data_and_math: 'Data & Math',
  economics: 'Economics', communication_and_reasoning: 'Communication & Reasoning', natural_sciences: 'Natural Sciences', humanities_and_design: 'Humanities & Design',
})
export const CREATOR_TRACK_BOUNDARY_INCLUDED = Object.freeze([
  'Track metadata, discipline, summary, and cadence (weeks, weekly minutes, 15m Minimum Day)', 'Milestone outline, capability objectives, and acyclic prerequisite DAG edges',
  'Verified T0 OER source references (canonicalUrl, CC-BY-4.0 / CC0-1.0 / Public-Domain, SHA-256 digests)', 'Inherited upstream fork lineage and required attribution notices',
  'Allowlisted budds.track.v1 schema envelope pinned to an immutable published revision ID',
] as const)
export const CREATOR_TRACK_BOUNDARY_EXCLUDED = Object.freeze([
  'Private study folders, uploaded PDFs, slides, and personal knowledge-base excerpts', 'Learner chat transcripts, personal study notes, and workspace session history',
  'Held-out assessment prompts and answer keys (Learn Standard #20 physical isolation)', 'Grading rubrics, criterionResults, scorer notes, and mastery thresholds (#20)',
  'Unverified candidate web sources held out of T0 mastery authority',
] as const)

const HTTP_URL_RE = /\bhttps?:\/\/[^\s"'<>)\]]+/giu
const DEFAULT_IDENTITY: CreatorTrackIdentity = Object.freeze({ displayName: 'Open Track Creator', handle: 'open-track-creator', workspaceRef: 'ws-private-creator-01' })
const isValidMode = (v: unknown): v is CreatorTrackMode => typeof v === 'string' && (CREATOR_TRACK_MODES as readonly string[]).includes(v)
const isValidDiscipline = (v: unknown): v is CreatorTrackDiscipline => typeof v === 'string' && (CREATOR_TRACK_DISCIPLINES as readonly string[]).includes(v)
const safeNormUrl = (u: string): string => { try { return normalizeCanonicalSourceUrl(u) } catch { return u.trim() } }
export const computeCreatorTrackFingerprint = (value: unknown): string => { try { return `ctfp_${sha256CreatorTrackHex(canonicalizeCreatorTrackJson(value)).slice(0, 32)}` } catch { return `ctfp_${sha256CreatorTrackHex(String(value)).slice(0, 32)}` } }
type ParsedIdentity = { readonly ok: true; readonly identity: CreatorTrackIdentity | null; readonly explicit: boolean; readonly key: string } | { readonly ok: false; readonly key: '__invalid__' }
const parseIdentity = (raw: unknown, treatUndefinedAsSignedOut = false): ParsedIdentity => {
  if (raw === undefined) return treatUndefinedAsSignedOut ? { ok: true, identity: null, explicit: true, key: '__signed_out__' } : { ok: true, identity: null, explicit: false, key: '__omitted__' }
  if (raw === null) return { ok: true, identity: null, explicit: true, key: '__null__' }
  if (typeof raw !== 'object') return { ok: false, key: '__invalid__' }
  const r = raw as Record<string, unknown>
  if (typeof r.workspaceRef !== 'string' || typeof r.displayName !== 'string' || typeof r.handle !== 'string') return { ok: false, key: '__invalid__' }
  const identity: CreatorTrackIdentity = { displayName: r.displayName.trim(), handle: r.handle.trim(), workspaceRef: r.workspaceRef.trim() }
  return identity.workspaceRef && identity.displayName && identity.handle ? { ok: true, identity, explicit: true, key: computeCreatorTrackFingerprint(identity) } : { ok: false, key: '__invalid__' }
}
const resolveCapabilities = (raw: Partial<CreatorTrackCapabilityFlags> | null | undefined): CreatorTrackCapabilityFlags => Object.freeze({ openTrackSchema: Boolean(raw?.openTrackSchema ?? (HAS_M5_CREATOR_TRACK_CAPABILITIES && LEARN_M5_CREATOR_TRACK_CAPABILITIES.openTrackSchema)), trackForkAndPublish: Boolean(raw?.trackForkAndPublish ?? (HAS_M5_CREATOR_TRACK_CAPABILITIES && LEARN_M5_CREATOR_TRACK_CAPABILITIES.trackForkAndPublish)), paidCreatorCommerce: Boolean(raw?.paidCreatorCommerce ?? (HAS_M5_CREATOR_TRACK_CAPABILITIES && LEARN_M5_CREATOR_TRACK_CAPABILITIES.paidCreatorCommerce)) })
const isValidUrlSet = (v: unknown): v is ReadonlySet<string> | ReadonlyArray<string> | NormalizedWithdrawnUrlIndex =>
  v instanceof Set || Array.isArray(v) ? [...v].every(x => typeof x === 'string') : v !== null && typeof v === 'object' && 'exactMatches' in v && 'querylessPathMatches' in v && v.exactMatches instanceof Set && v.querylessPathMatches instanceof Set && [...v.exactMatches, ...v.querylessPathMatches].every(x => typeof x === 'string')
const collectRawUrlList = (input: ReadonlySet<string> | ReadonlyArray<string> | NormalizedWithdrawnUrlIndex): string[] =>
  'exactMatches' in input ? [...new Set([...input.exactMatches, ...input.querylessPathMatches])].sort() : [...new Set([...input].filter(u => u.trim().length > 0).map(normalizeCanonicalSourceUrl))].sort()
const resolveAuthority = (auth: CanonicalWithdrawalAuthority | null | undefined, urls: ReadonlySet<string> | ReadonlyArray<string> | null | undefined): CanonicalWithdrawalAuthority => {
  if (!auth || typeof auth !== 'object') return { status: 'unavailable', reason: 'missing_withdrawal_authority' }
  if (auth.status !== 'complete') return auth.status === 'unavailable' || auth.status === 'incomplete_overflow' ? auth : { status: 'unavailable', reason: 'invalid_status' }
  if (!isValidUrlSet(auth.withdrawnCanonicalUrls) || (urls !== undefined && !isValidUrlSet(urls))) return { status: 'unavailable', reason: 'invalid_withdrawn_urls' }
  return { status: 'complete', withdrawnCanonicalUrls: [...new Set([...collectRawUrlList(auth.withdrawnCanonicalUrls), ...(urls !== undefined ? collectRawUrlList(urls) : [])])].sort() }
}

function evaluateDraftWithdrawal(draft: CreatorTrackDraft, index: NormalizedWithdrawnUrlIndex, suppressedIds: ReadonlySet<string>) {
  const direct = new Set<string>(); const inherited = new Set<string>()
  const checkUrl = (url: string | null | undefined, isInh: boolean) => { if (!url) return; const hit = (/^http:\/\//iu.test(url) ? [url, `https://${url.slice(7)}`] : [url]).find(c => isCanonicalSourceUrlWithdrawn(c, index)); if (hit) (isInh ? inherited : direct).add(normalizeCanonicalSourceUrl(hit)) }
  const checkText = (text: string | null | undefined, isInh: boolean) => { if (text) for (const m of text.normalize('NFKC').replace(/\p{Cf}/gu, '').matchAll(HTTP_URL_RE)) checkUrl(m[0].replace(/[.,;:!?]+$/u, ''), isInh) }
  const m = draft.manifest
  for (const t of [m.title, m.subtitle, m.summary, m.creatorDisplayName, ...m.learningOutcomes]) checkText(t, false)
  for (const ms of m.milestones) { checkText(ms.title, false); checkText(ms.description, false) }
  for (const o of m.objectives) { checkText(o.title, false); checkText(o.capability, false) }
  for (const mat of m.instructionalMaterials) { checkText(mat.title, false); checkText(mat.summary, false); checkText(mat.mediaDescription, false) }
  for (const s of m.sources) { checkUrl(s.canonicalUrl, false); checkText(s.title, false); checkText(s.creator, false); checkText(s.attribution, false); checkText(s.origin === 'oer_t0' ? s.publisher : s.originalWorkAuthorization.authorAttestation, false) }
  for (const a of m.attributionChain) { for (const u of a.sourceCanonicalUrls) checkUrl(u, a.inherited); checkText(a.creatorDisplayName, a.inherited); checkText(a.attributionText, a.inherited) }
  const lin = draft.forkLineage; let ancestorSuppressed = suppressedIds.has(draft.trackId)
  if (lin) {
    ancestorSuppressed = ancestorSuppressed || suppressedIds.has(lin.parentTrackId) || suppressedIds.has(lin.rootTrackId) || lin.ancestorTrackIds.some(id => suppressedIds.has(id))
    for (const d of lin.inheritedSourceDependencies) { checkUrl(d.canonicalUrl, true); checkText(d.attribution, true) }
    for (const u of lin.inheritedTextReferenceUrls) checkUrl(u, true)
    for (const a of lin.inheritedAttributionChain) { for (const u of a.sourceCanonicalUrls) checkUrl(u, true); checkText(a.creatorDisplayName, true); checkText(a.attributionText, true) }
  }
  const total = new Set([...direct, ...inherited]).size + (ancestorSuppressed && inherited.size === 0 ? 1 : 0)
  return { withdrawn: total > 0, totalCount: total, inheritedTriggered: inherited.size > 0 || ancestorSuppressed }
}
function buildStarterDraft(idSuffix: string, identity: CreatorTrackIdentity, nowMs: number, replacement: boolean): CreatorTrackDraft {
  const trackId = `trk-draft-${idSuffix}`
  return {
    status: 'draft', draftId: `draft-${idSuffix}`, trackId, ownerWorkspaceRef: identity.workspaceRef, privateAuthorNotes: null, basePublishedRevisionNumber: null, forkLineage: null, updatedAtMs: nowMs,
    manifest: {
      schemaVersion: BUDDS_CREATOR_TRACK_SCHEMA_VERSION, trackId, slug: `open-oer-track-${idSuffix}`, title: replacement ? 'Replacement Open OER Track' : 'Untitled Open OER Track',
      subtitle: 'Outline milestones and attach authoritatively verified CC-BY-4.0, CC0-1.0, or Public-Domain references.',
      summary: 'A clean open-licensed curriculum draft isolated from private workspace folders and Learn Standard #20 assessments.',
      discipline: 'data_and_math', language: 'en', creatorDisplayName: identity.displayName, creatorHandle: identity.handle, tags: ['open-oer'],
      learningOutcomes: ['Analyze core domain concepts using verified open-licensed references.', 'Apply milestone methods independently with traceable source provenance.'],
      cadence: { estimatedWeeks: 4, weeklyMinutes: 120, minimumDayMinutes: 15 }, pricing: { model: 'free', currency: null, priceCents: 0 }, prerequisiteEdges: [],
      milestones: [{ key: 'ms-foundations', order: 0, title: 'Core Foundations', description: 'Establish foundational terminology and worked methods from open references.' }],
      objectives: [{ key: 'obj-core-concepts', milestoneKey: 'ms-foundations', order: 0, title: 'Foundational reasoning and terminology', capability: 'Explain and apply core domain principles using attributed T0 sources.', estimatedMinutes: 45, depth: 'foundational', sourceAliases: ['src-pending-oer'] }],
      instructionalMaterials: [{ materialId: `mat-${idSuffix}-1`, objectiveKey: 'obj-core-concepts', kind: 'reading_pointer', title: 'Open Foundations Reading Pointer', summary: 'Structured reading pointer awaiting an authoritatively verified CC-BY-4.0 open course source.', mediaDescription: null, sourceAlias: 'src-pending-oer', awardsMastery: false, disjointFromScoredAssessments: true }],
      sources: [{ sourceAlias: 'src-pending-oer', origin: 'oer_t0', title: 'Unverified Starter OER Reference', creator: 'Pending OER Verification', publisher: 'Pending OER Verification', canonicalUrl: 'https://oer.example.org/open-tracks/pending-source', licenseId: 'CC-BY-4.0', licenseUrl: 'https://creativecommons.org/licenses/by/4.0/', licenseVersion: '4.0', attribution: 'Pending authoritative T0 OER rights verification before publication.', rightsStatus: 'unknown', rightsVerificationStatus: 'unverified_hold', provenanceTier: 'T1', licenseEvidenceDigest: CREATOR_TRACK_PENDING_EVIDENCE_DIGEST, rightsDependent: true }],
      attributionChain: [{ entryId: `attr-${trackId}-r1`, trackId, revisionNumber: 1, creatorDisplayName: identity.displayName, licenseId: 'CC-BY-4.0', licenseVersion: '4.0', attributionText: `Draft authored by ${identity.displayName} under CC-BY-4.0 pending T0 source verification.`, sourceCanonicalUrls: [], inherited: false }],
    },
  }
}
const buildPublishedRevision = (draft: CreatorTrackDraft, revisionNumber: number, publishedAtMs: number, authority: CanonicalWithdrawalAuthority, parentRevision?: PublishedCreatorTrackRevision): PublishedCreatorTrackRevision =>
  publishCreatorTrackDraft(draft, { revisionId: `rev-${draft.trackId}-v${revisionNumber}`, revisionNumber, publishedAtMs, withdrawalAuthority: authority, ...(parentRevision ? { parentPublishedRevision: parentRevision } : {}) })

export function useLearnM5CreatorTracks(options: UseLearnM5CreatorTracksOptions) {
  const controllerEpoch = ref(0); const templateFingerprint = ref(''); const lifecycle = ref<CreatorTrackLifecycle>('disabled')
  const activeMode = ref<CreatorTrackMode>(isValidMode(options.initialMode) ? options.initialMode : 'catalog')
  const capabilities = shallowRef<CreatorTrackCapabilityFlags>(resolveCapabilities(undefined))
  const unavailableReason = ref<CreatorTrackUnavailableReason | null>(null); const unavailableMessage = ref<string | null>(null)
  const isWithdrawn = ref(false); const suppressionTitle = ref<string | null>(null); const suppressionNotice = ref<string | null>(null)
  const withdrawnSourceCount = ref(0); const inheritedWithdrawalTriggered = ref(false)
  const disciplineFilter = ref<'all' | CreatorTrackDiscipline>('all'); const selectedTrackId = ref<string | null>(null)
  const projectedCatalog = shallowRef<readonly PublicCreatorTrackProjection[]>([]); const activeTrack = shallowRef<PublicCreatorTrackProjection | null>(null)
  const activeEnrollment = shallowRef<CreatorTrackEnrollmentResult | null>(null); const enrolledTrackIds = ref<readonly string[]>([])
  const workingDraft = shallowRef<CreatorTrackDraft | null>(null); const draftRights = shallowRef<CreatorTrackRightsVerificationResult | null>(null)
  const draftStandard20Violations = shallowRef<readonly CreatorTrackStandard20Violation[]>([]); const draftSchemaIssues = shallowRef<readonly string[]>([])
  const allowlistedPayloadJson = ref(''); const jsonPreviewUnavailableReason = ref<string | null>(null); const showJsonPreview = ref(false)
  const publishedSuccessRevision = ref<number | null>(null); const statusMessage = ref(''); const actionError = ref<string | null>(null); const liveAnnouncement = ref('')

  let validatedRevisionsById = new Map<string, PublishedCreatorTrackRevision>(); let localPublishedRevisions: PublishedCreatorTrackRevision[] = []
  let localEnrolledIds = new Set<string>(); let localDraftOverride: CreatorTrackDraft | null = null
  let replacementDraftActive = false; let lastExternalDraftFp = ''; let lastIdentityKey = ''; let lastLiveSyncGen = -1; let draftCounter = 0
  const hadExplicitIdentity = ref(false)

  const readRawNowMs = (): unknown => toValue(options.nowMs)
  const resolveAuthoritativeNowMs = (): number | null => { const r = readRawNowMs(); return typeof r === 'number' && Number.isSafeInteger(r) && r >= 0 ? r : null }
  const resolveDraftNowMs = (): number | null => { const a = resolveAuthoritativeNowMs(); return a !== null ? a : readRawNowMs() === undefined ? Date.now() : null }
  const readRawIdentity = (): unknown => toValue(options.creatorIdentity)
  const readParsedIdentity = (): ParsedIdentity => parseIdentity(readRawIdentity(), hadExplicitIdentity.value)
  const resolveIdentity = (): CreatorTrackIdentity | null => { const p = readParsedIdentity(); return !p.ok ? null : p.explicit ? p.identity : DEFAULT_IDENTITY }
  const currentAuthority = (): CanonicalWithdrawalAuthority => resolveAuthority(toValue(options.withdrawalAuthority), toValue(options.withdrawnCanonicalUrls))
  function clearContentRefs(wipeCatalog: boolean): void {
    if (wipeCatalog) { projectedCatalog.value = []; enrolledTrackIds.value = []; selectedTrackId.value = null; validatedRevisionsById = new Map(); localPublishedRevisions = []; localEnrolledIds = new Set(); replacementDraftActive = false }
    activeTrack.value = null; activeEnrollment.value = null; workingDraft.value = null; draftRights.value = null; draftStandard20Violations.value = []; draftSchemaIssues.value = []
    allowlistedPayloadJson.value = ''; jsonPreviewUnavailableReason.value = null; showJsonPreview.value = false; publishedSuccessRevision.value = null; statusMessage.value = ''; actionError.value = null; liveAnnouncement.value = ''; localDraftOverride = null
  }
  const clearAlertRefs = (): void => { unavailableReason.value = null; unavailableMessage.value = null; isWithdrawn.value = false; suppressionTitle.value = null; suppressionNotice.value = null; withdrawnSourceCount.value = 0; inheritedWithdrawalTriggered.value = false }
  const commitEpoch = (nextFp: string): void => { if (nextFp !== templateFingerprint.value || controllerEpoch.value === 0) { controllerEpoch.value += 1; templateFingerprint.value = nextFp } }
  const failClosedUnavailable = (reason: CreatorTrackUnavailableReason, message: string, checkingAccess: boolean, caps: CreatorTrackCapabilityFlags, identityKey: string): void => {
    clearContentRefs(true); clearAlertRefs(); lifecycle.value = 'unavailable'; unavailableReason.value = reason; unavailableMessage.value = message
    commitEpoch(computeCreatorTrackFingerprint({ state: 'unavailable', reason, mode: activeMode.value, checkingAccess, caps, identityKey }))
  }
  const failClosedWithdrawn = (count: number, inherited: boolean, checkingAccess: boolean, caps: CreatorTrackCapabilityFlags, cleanCatalog: readonly PublicCreatorTrackProjection[], identityKey: string): void => {
    clearContentRefs(false); clearAlertRefs(); projectedCatalog.value = cleanCatalog; isWithdrawn.value = true; suppressionTitle.value = CREATOR_TRACK_WITHDRAWN_SUPPRESSED_TITLE; suppressionNotice.value = CREATOR_TRACK_WITHDRAWN_SUPPRESSION_NOTICE
    withdrawnSourceCount.value = Math.max(1, count); inheritedWithdrawalTriggered.value = inherited; lifecycle.value = 'withdrawn_suppressed'
    commitEpoch(computeCreatorTrackFingerprint({ state: 'withdrawn_suppressed', count: Math.max(1, count), inherited, mode: activeMode.value, checkingAccess, caps, cleanCount: cleanCatalog.length, identityKey }))
  }

  function syncControllerState(): void {
    const enabled = Boolean(toValue(options.enabled)); const checkingAccess = Boolean(toValue(options.checkingAccess))
    const caps = resolveCapabilities(options.capabilities ? toValue(options.capabilities) : undefined)
    capabilities.value = caps
    if (readRawIdentity() !== undefined) hadExplicitIdentity.value = true
    if (!enabled || !caps.openTrackSchema) { clearContentRefs(true); clearAlertRefs(); lastIdentityKey = ''; lastExternalDraftFp = ''; lastLiveSyncGen = -1; lifecycle.value = 'disabled'; commitEpoch(computeCreatorTrackFingerprint({ state: 'disabled', enabled, checkingAccess, mode: activeMode.value, caps })); return }
    const liveSync = options.liveSync ? toValue(options.liveSync) : null
    if (liveSync?.authoritative && liveSync.generation !== lastLiveSyncGen) { lastLiveSyncGen = liveSync.generation; localPublishedRevisions = []; localEnrolledIds = new Set(); localDraftOverride = null; replacementDraftActive = false; publishedSuccessRevision.value = null; statusMessage.value = '' }
    const serverSuppressedIds = new Set<string>(liveSync?.suppressedTrackIds ?? []); if (liveSync?.suppressedState?.trackId) serverSuppressedIds.add(liveSync.suppressedState.trackId)
    const parsedId = readParsedIdentity()
    if (!parsedId.ok || parsedId.explicit) hadExplicitIdentity.value = true
    if (lastIdentityKey !== '' && parsedId.key !== lastIdentityKey) { clearContentRefs(true); disciplineFilter.value = 'all'; lastExternalDraftFp = '' }
    lastIdentityKey = parsedId.key
    const authority = currentAuthority()
    if (authority.status !== 'complete') { failClosedUnavailable('withdrawal_authority_unavailable', CREATOR_TRACK_WITHDRAWAL_AUTHORITY_UNAVAILABLE_NOTICE, checkingAccess, caps, parsedId.key); return }
    if (!parsedId.ok) { failClosedUnavailable('invalid_envelope', 'Creator workspace identity could not be validated and the track monograph has been withheld.', checkingAccess, caps, parsedId.key); return }
    const withdrawnIndex = buildWithdrawnCanonicalUrlIndex(collectRawUrlList(authority.withdrawnCanonicalUrls))

    const rawExternalDraft = toValue(options.draft)
    const extDraftFp = rawExternalDraft == null ? '__none__' : computeCreatorTrackFingerprint(rawExternalDraft)
    if (extDraftFp !== lastExternalDraftFp) { lastExternalDraftFp = extDraftFp; localDraftOverride = null; replacementDraftActive = false }
    const failInvalid = (msg = 'Published track payload could not be validated against budds.track.v1 and has been withheld.') => failClosedUnavailable('invalid_envelope', msg, checkingAccess, caps, parsedId.key)
    const rawRevisions = toValue(options.publishedRevisions)
    if (rawRevisions != null && !Array.isArray(rawRevisions)) { failInvalid(); return }
    const effectiveServerSuppressedIds = expandSuppressedDescendantTrackIds([...(rawRevisions ?? []), ...localPublishedRevisions], serverSuppressedIds)
    const mergedRawRevisions: unknown[] = [...(rawRevisions ?? [])].filter(r => r === null || typeof r !== 'object' || !effectiveServerSuppressedIds.has(String((r as { trackId?: unknown }).trackId ?? '')))
    for (const loc of localPublishedRevisions) {
      if (effectiveServerSuppressedIds.has(loc.trackId)) continue
      const idx = mergedRawRevisions.findIndex(r => r !== null && typeof r === 'object' && (r as { trackId?: unknown }).trackId === loc.trackId)
      if (idx >= 0) mergedRawRevisions[idx] = loc; else mergedRawRevisions.push(loc)
    }
    if (mergedRawRevisions.length > CREATOR_TRACK_LIMITS.maxForkTreeNodes) { failInvalid(); return }
    const validatedList: PublishedCreatorTrackRevision[] = []
    for (const rawRev of mergedRawRevisions) {
      if (detectCreatorTrackStandard20Violation(rawRev).length > 0) { failClosedUnavailable('disclosure_rejected', 'Published track payload failed Learn Standard #20 isolation checks and has been withheld.', checkingAccess, caps, parsedId.key); return }
      try { validatedList.push(validatePublishedCreatorTrackRevision(rawRev)) }
      catch { failInvalid(); return }
    }
    const suppressedIds = new Set<string>(effectiveServerSuppressedIds); const nextRevMap = new Map<string, PublishedCreatorTrackRevision>(); const cleanProjections: PublicCreatorTrackProjection[] = []
    const primaryTrackId = validatedList[0]?.trackId ?? null
    let firstSuppressedHit: { count: number; inherited: boolean } | null = null; let targetSuppressedHit: { count: number; inherited: boolean } | null = null
    try {
      const cascadeMap = evaluateForkTreeWithdrawalCascade(validatedList, authority)
      for (const rev of validatedList) {
        nextRevMap.set(rev.trackId, rev)
        const evalRes = cascadeMap.get(rev.trackId)!
        if (evalRes.availability === 'source_withdrawn_suppressed') {
          suppressedIds.add(rev.trackId); const hit = { count: Math.max(1, evalRes.totalWithdrawnCount), inherited: evalRes.inheritedWithdrawalTriggered }
          if (!firstSuppressedHit) firstSuppressedHit = hit
          if (selectedTrackId.value === rev.trackId || (selectedTrackId.value === null && rev.trackId === primaryTrackId)) targetSuppressedHit = hit
          continue
        }
        const proj = projectPublicCreatorTrack(rev, { withdrawalAuthority: authority })
        if (proj.availability === 'available') cleanProjections.push(proj)
      }
    }
    catch { failInvalid(); return }
    const suppressedCatalogHit = targetSuppressedHit ?? (cleanProjections.length === 0 ? firstSuppressedHit : null)
    validatedRevisionsById = nextRevMap
    const extEnrolled = options.enrolledTrackIds ? toValue(options.enrolledTrackIds) : undefined
    enrolledTrackIds.value = [...new Set([...(Array.isArray(extEnrolled) ? extEnrolled : []), ...localEnrolledIds])].filter(id => !effectiveServerSuppressedIds.has(id))
    let resolvedDraft: CreatorTrackDraft | null = localDraftOverride
    if (!resolvedDraft && rawExternalDraft != null) {
      const parsedDraft = creatorTrackDraftSchema.safeParse(rawExternalDraft)
      if (!parsedDraft.success) { failInvalid('Private track draft failed budds.track.v1 validation and has been withheld.'); return }
      resolvedDraft = parsedDraft.data
    }
    if (resolvedDraft && parsedId.explicit && (!parsedId.identity || resolvedDraft.ownerWorkspaceRef !== parsedId.identity.workspaceRef)) {
      failClosedUnavailable('disclosure_rejected', parsedId.identity ? 'Private track draft belongs to a different workspace and has been withheld.' : 'Private track draft requires an active matching creator workspace and has been withheld.', checkingAccess, caps, parsedId.key); return
    }
    let nextViolations: readonly CreatorTrackStandard20Violation[] = []
    if (resolvedDraft) {
      nextViolations = [...detectCreatorTrackStandard20Violation(resolvedDraft.manifest), ...(resolvedDraft.forkLineage ? detectCreatorTrackStandard20Violation(resolvedDraft.forkLineage) : [])]
      if (!localDraftOverride && nextViolations.length > 0) { failClosedUnavailable('disclosure_rejected', 'Private track draft manifest failed Learn Standard #20 isolation checks and has been withheld.', checkingAccess, caps, parsedId.key); return }
    }
    const draftWithdrawal = resolvedDraft ? evaluateDraftWithdrawal(resolvedDraft, withdrawnIndex, suppressedIds) : null; const srvSupp = liveSync?.suppressedState ?? null
    if (activeMode.value !== 'catalog' && (draftWithdrawal?.withdrawn || (srvSupp?.source === 'active_draft' && !replacementDraftActive))) { failClosedWithdrawn(draftWithdrawal?.withdrawn ? draftWithdrawal.totalCount : srvSupp!.withdrawnSourceCount, draftWithdrawal?.withdrawn ? draftWithdrawal.inheritedTriggered : srvSupp!.inheritedWithdrawalTriggered, checkingAccess, caps, cleanProjections, parsedId.key); return }
    if (activeMode.value === 'catalog' && ((suppressedCatalogHit && (!selectedTrackId.value || suppressedIds.has(selectedTrackId.value))) || (srvSupp?.source === 'selected_track' && (!selectedTrackId.value || selectedTrackId.value === srvSupp.trackId || cleanProjections.length === 0)))) { const hit = suppressedCatalogHit ?? { count: srvSupp!.withdrawnSourceCount, inherited: srvSupp!.inheritedWithdrawalTriggered }; failClosedWithdrawn(hit.count, hit.inherited, checkingAccess, caps, cleanProjections, parsedId.key); return }
    if (draftWithdrawal?.withdrawn || (srvSupp?.source === 'active_draft' && !replacementDraftActive)) resolvedDraft = null
    clearAlertRefs(); projectedCatalog.value = cleanProjections
    if (liveSync?.mutationRefusal) { actionError.value = liveSync.mutationRefusal.detail || liveSync.mutationRefusal.reason; liveAnnouncement.value = actionError.value }
    else if (liveSync?.authoritative) actionError.value = null
    if (cleanProjections.length === 0) { selectedTrackId.value = null; activeTrack.value = null; activeEnrollment.value = null }
    else {
      const current = cleanProjections.find(t => t.trackId === selectedTrackId.value) ?? cleanProjections[0]!
      selectedTrackId.value = current.trackId; activeTrack.value = current
      const rev = validatedRevisionsById.get(current.trackId); const entitlements = options.purchaseEntitlements ? toValue(options.purchaseEntitlements) : undefined
      const rawNow = readRawNowMs(); const authNow = resolveAuthoritativeNowMs()
      if (!rev) activeEnrollment.value = null
      else if (authNow === null && (rev.manifest.pricing.model === 'paid' || rawNow !== undefined)) activeEnrollment.value = Object.freeze({ eligible: false, reason: 'billing_unavailable', pricingModel: rev.manifest.pricing.model, availability: 'available', billingRequired: rev.manifest.pricing.model === 'paid', entitlementId: null })
      else {
        try { activeEnrollment.value = evaluateCreatorTrackEnrollment({ revision: rev, nowMs: authNow ?? Date.now(), withdrawalAuthority: authority, openTrackSchemaEnabled: caps.openTrackSchema, paidCreatorCommerceEnabled: caps.paidCreatorCommerce, billingServiceAvailable: options.billingServiceAvailable ? Boolean(toValue(options.billingServiceAvailable)) : false, purchaseEntitlement: entitlements?.[current.trackId] }) }
        catch { failInvalid('Published track enrollment could not be validated and has been withheld.'); return }
      }
    }
    workingDraft.value = resolvedDraft
    if (resolvedDraft) {
      const rights = verifyCreatorTrackSourceRights(resolvedDraft.manifest); const schemaRes = creatorTrackManifestSchema.safeParse(resolvedDraft.manifest)
      draftRights.value = rights; draftStandard20Violations.value = nextViolations
      draftSchemaIssues.value = schemaRes.success ? [] : schemaRes.error.issues.map(i => `${i.path.join('.') || 'manifest'}: ${i.message}`)
      const authNow = resolveAuthoritativeNowMs(); const nextRev = (resolvedDraft.basePublishedRevisionNumber ?? 0) + 1
      const parentRev = resolvedDraft.forkLineage ? validatedRevisionsById.get(resolvedDraft.forkLineage.parentTrackId) : undefined
      const blocked = nextViolations.length > 0 ? 'Exact JSON preview unavailable: resolve Learn Standard #20 isolation violations first.'
        : !rights.t0Eligible ? 'Exact JSON preview unavailable: all sources must pass authoritative T0 OER verification before publication.'
          : !schemaRes.success ? 'Exact JSON preview unavailable: resolve budds.track.v1 schema validation issues first.'
            : authNow === null ? 'Exact JSON preview unavailable: authoritative timestamp (nowMs) is required to build the publishable revision.'
              : resolvedDraft.forkLineage && !parentRev ? 'Exact JSON preview unavailable: authoritative parent published revision is required for fork verification.' : null
      if (blocked) { allowlistedPayloadJson.value = ''; showJsonPreview.value = false; jsonPreviewUnavailableReason.value = blocked }
      else {
        try { allowlistedPayloadJson.value = JSON.stringify(buildPublishedRevision(resolvedDraft, nextRev, authNow!, authority, parentRev), null, 2); jsonPreviewUnavailableReason.value = null }
        catch { allowlistedPayloadJson.value = ''; showJsonPreview.value = false; jsonPreviewUnavailableReason.value = 'Exact JSON preview unavailable: draft did not pass budds.track.v1 pre-publish verification.' }
      }
    }
    else { draftRights.value = null; draftStandard20Violations.value = []; draftSchemaIssues.value = []; allowlistedPayloadJson.value = ''; jsonPreviewUnavailableReason.value = null; showJsonPreview.value = false }

    const isEmpty = activeMode.value === 'catalog' ? cleanProjections.length === 0 : resolvedDraft === null
    if (isEmpty) { lifecycle.value = 'empty'; commitEpoch(computeCreatorTrackFingerprint({ state: 'empty', mode: activeMode.value, checkingAccess, caps, identityKey: parsedId.key })); return }
    lifecycle.value = checkingAccess ? 'pending_access' : 'ready'
    commitEpoch(computeCreatorTrackFingerprint({ state: lifecycle.value, mode: activeMode.value, checkingAccess, caps, identityKey: parsedId.key, selectedTrackId: selectedTrackId.value, catalogDigests: cleanProjections.map(t => `${t.trackId}:${t.canonicalDigest}`), draftDigest: resolvedDraft ? computeCreatorTrackFingerprint(resolvedDraft.manifest) : null, replacementDraftActive }))
  }
  const fpOrTag = (getter: (() => unknown) | undefined): string => { if (!toValue(options.enabled)) return '__disabled__'; const raw = getter?.(); return raw == null || (Array.isArray(raw) && raw.length === 0) ? '__empty__' : computeCreatorTrackFingerprint(raw) }
  watch([
    () => Boolean(toValue(options.enabled)), () => Boolean(toValue(options.checkingAccess)), () => activeMode.value,
    () => computeCreatorTrackFingerprint(resolveCapabilities(options.capabilities ? toValue(options.capabilities) : undefined)),
    () => (toValue(options.enabled) ? readParsedIdentity().key : '__disabled__'), () => fpOrTag(() => toValue(options.publishedRevisions)), () => fpOrTag(() => toValue(options.draft)),
    () => (toValue(options.enabled) ? computeCreatorTrackFingerprint(currentAuthority()) : '__disabled__'), () => fpOrTag(options.enrolledTrackIds ? () => toValue(options.enrolledTrackIds) : undefined),
    () => fpOrTag(options.purchaseEntitlements ? () => toValue(options.purchaseEntitlements) : undefined), () => fpOrTag(options.liveSync ? () => toValue(options.liveSync) : undefined),
    () => (toValue(options.enabled) ? `${Boolean(options.billingServiceAvailable ? toValue(options.billingServiceAvailable) : false)}:${(() => { const r = readRawNowMs(); const a = resolveAuthoritativeNowMs(); return a !== null ? `ok:${a}` : r === undefined ? 'omitted' : `bad:${String(r)}` })()}` : '__disabled__'),
  ], () => syncControllerState(), { immediate: true, flush: 'sync' })

  const isEnabled = computed(() => lifecycle.value !== 'disabled'); const isCheckingAccess = computed(() => Boolean(toValue(options.checkingAccess)))
  const canForkAndPublish = computed(() => isEnabled.value && capabilities.value.trackForkAndPublish && resolveIdentity() !== null)
  const gatedActionsDisabled = computed(() => !isEnabled.value || isCheckingAccess.value || lifecycle.value === 'unavailable')
  const enrollDisabled = computed(() => gatedActionsDisabled.value || lifecycle.value !== 'ready' || !activeTrack.value || !activeEnrollment.value?.eligible)
  const forkDisabled = computed(() => gatedActionsDisabled.value || !canForkAndPublish.value || lifecycle.value !== 'ready' || !activeTrack.value?.forkable)
  const replaceDisabled = computed(() => gatedActionsDisabled.value || !canForkAndPublish.value || lifecycle.value !== 'withdrawn_suppressed')
  const publishDisabled = computed(() => gatedActionsDisabled.value || !canForkAndPublish.value || lifecycle.value !== 'ready' || !workingDraft.value || !draftRights.value?.t0Eligible || draftStandard20Violations.value.length > 0 || draftSchemaIssues.value.length > 0 || resolveAuthoritativeNowMs() === null || !allowlistedPayloadJson.value)
  const availableDisciplines = computed<readonly CreatorTrackDiscipline[]>(() => [...new Set(projectedCatalog.value.map(t => t.discipline))])
  const filteredCatalog = computed<readonly PublicCreatorTrackProjection[]>(() => (disciplineFilter.value === 'all' ? projectedCatalog.value : projectedCatalog.value.filter(t => t.discipline === disciplineFilter.value)))
  const isSelectedTrackEnrolled = computed(() => Boolean(activeTrack.value && enrolledTrackIds.value.includes(activeTrack.value.trackId)))
  const nextRevisionNumber = computed(() => (workingDraft.value?.basePublishedRevisionNumber ?? 0) + 1)

  const setMode = (nextMode: CreatorTrackMode): void => {
    if (!isEnabled.value || lifecycle.value === 'unavailable' || !isValidMode(nextMode) || activeMode.value === nextMode) return
    actionError.value = null; statusMessage.value = ''; activeMode.value = nextMode
    if (lifecycle.value !== 'withdrawn_suppressed') liveAnnouncement.value = nextMode === 'catalog' ? 'Switched to Open Directory.' : nextMode === 'authoring' ? 'Switched to Private Draft.' : 'Switched to Publish Check.'
    options.onModeChange?.(nextMode)
  }
  const setDisciplineFilter = (filter: 'all' | CreatorTrackDiscipline): void => {
    if (!isEnabled.value || lifecycle.value === 'unavailable' || (filter !== 'all' && !isValidDiscipline(filter))) return
    disciplineFilter.value = filter; if (filteredCatalog.value.length > 0 && !filteredCatalog.value.some(t => t.trackId === selectedTrackId.value)) { selectedTrackId.value = filteredCatalog.value[0]!.trackId; syncControllerState() }
  }
  const selectTrack = (trackId: string): void => { if (isEnabled.value && lifecycle.value !== 'unavailable' && projectedCatalog.value.some(t => t.trackId === trackId)) { selectedTrackId.value = trackId; actionError.value = null; statusMessage.value = ''; syncControllerState() } }
  const browseVerifiedTracks = (): void => { if (isEnabled.value && lifecycle.value !== 'unavailable' && projectedCatalog.value.length > 0) { selectedTrackId.value = projectedCatalog.value[0]!.trackId; activeMode.value = 'catalog'; syncControllerState() } }
  const toggleJsonPreview = (): void => { if (isEnabled.value && lifecycle.value !== 'withdrawn_suppressed' && lifecycle.value !== 'unavailable' && draftStandard20Violations.value.length === 0 && allowlistedPayloadJson.value) showJsonPreview.value = !showJsonPreview.value }
  function enrollSelectedTrack(): CreatorTrackEnrollmentResult | null {
    if (enrollDisabled.value || !activeTrack.value || !activeEnrollment.value) return null
    const target = activeTrack.value; const enrollment = activeEnrollment.value
    localEnrolledIds.add(target.trackId); enrolledTrackIds.value = [...new Set([...enrolledTrackIds.value, target.trackId])]
    statusMessage.value = target.pricing.model === 'paid' ? 'Enrolled in your Today desk. Track milestones synced from verified T0 sources.' : 'Enrolled free in your Today desk. Track milestones synced from verified T0 sources.'
    liveAnnouncement.value = statusMessage.value
    options.onEnroll?.({ trackId: target.trackId, revisionId: target.revisionId, revisionNumber: target.revisionNumber, enrollment, epoch: controllerEpoch.value })
    return enrollment
  }
  function forkSelectedTrack(): CreatorTrackDraft | null {
    if (forkDisabled.value || !activeTrack.value) return null
    const parent = validatedRevisionsById.get(activeTrack.value.trackId); const nowMs = resolveDraftNowMs(); const id = resolveIdentity()
    if (!parent || nowMs === null || !id) { if (nowMs === null) actionError.value = 'Authoritative timestamp (nowMs) is invalid.'; return null }
    draftCounter += 1
    try {
      const forked = deriveForkedTrackDraft(parent, { newDraftId: `draft-fork-${draftCounter}`, newTrackId: `trk-fork-${draftCounter}`, newSlug: `${parent.manifest.slug}-fork-${draftCounter}`.slice(0, 64).replace(/-+$/u, ''), newCreatorDisplayName: id.displayName, newCreatorHandle: id.handle, ownerWorkspaceRef: id.workspaceRef, updatedAtMs: nowMs, withdrawalAuthority: currentAuthority() })
      localDraftOverride = forked; publishedSuccessRevision.value = null; activeMode.value = 'authoring'; syncControllerState()
      if (lifecycle.value === 'ready') { statusMessage.value = 'Forked to private draft with inherited upstream OER attribution preserved.'; liveAnnouncement.value = statusMessage.value; options.onFork?.({ parentTrackId: parent.trackId, parentRevisionId: parent.revisionId, draft: forked, epoch: controllerEpoch.value }) }
      return forked
    }
    catch (err) { actionError.value = err instanceof Error ? err.message : 'Unable to fork track.'; return null }
  }
  function openStarterDraft(replacement: boolean): CreatorTrackDraft | null {
    const nowMs = resolveDraftNowMs(); const id = resolveIdentity()
    if ((replacement ? replaceDisabled.value : gatedActionsDisabled.value || !canForkAndPublish.value || lifecycle.value === 'withdrawn_suppressed') || nowMs === null || !id) return null
    draftCounter += 1; const parsed = creatorTrackDraftSchema.safeParse(buildStarterDraft(`${replacement ? 'replace' : 'blank'}-${draftCounter}`, id, nowMs, replacement))
    if (!parsed.success) { actionError.value = `Unable to create ${replacement ? 'replacement' : 'starter'} draft for current creator identity.`; return null }
    localDraftOverride = parsed.data; if (replacement) replacementDraftActive = true
    publishedSuccessRevision.value = null; activeMode.value = 'authoring'; syncControllerState()
    if (lifecycle.value === 'ready') {
      statusMessage.value = replacement ? 'Opened a clean private draft. Attach a verified CC-BY-4.0, CC0-1.0, or Public-Domain source before publishing.' : 'Started a new private draft. Attach an authoritatively verified T0 source before publishing.'
      liveAnnouncement.value = statusMessage.value
      if (replacement) options.onReplaceWithdrawn?.({ epoch: controllerEpoch.value }); else options.onDraftChange?.(parsed.data)
    }
    return parsed.data
  }
  const startBlankDraft = (): CreatorTrackDraft | null => openStarterDraft(false)
  const openReplacementDraft = (): CreatorTrackDraft | null => openStarterDraft(true)
  function updateDraftField(patch: CreatorTrackDraftPatch): void {
    const nowMs = resolveDraftNowMs(); if (gatedActionsDisabled.value || !canForkAndPublish.value || lifecycle.value !== 'ready' || !workingDraft.value || nowMs === null) return
    const prev = workingDraft.value; const L = CREATOR_TRACK_LIMITS
    const clamp = (v: number | undefined, cur: number, lo: number, hi: number) => (v !== undefined && Number.isFinite(v) ? Math.max(lo, Math.min(hi, Math.round(v))) : cur)
    let nextSources = prev.manifest.sources; let nextAttribution = prev.manifest.attributionChain
    if (patch.sourceUrl !== undefined && prev.manifest.sources.length > 0) {
      const trimmed = patch.sourceUrl.trim(); const cur = prev.manifest.sources[0]!; const nextUrl = cur.origin === 'oer_t0' ? trimmed : (trimmed || null)
      if (nextUrl !== cur.canonicalUrl) {
        const invalidated = cur.origin === 'oer_t0'
          ? { sourceAlias: cur.sourceAlias, origin: 'oer_t0' as const, title: cur.title, creator: cur.creator, publisher: cur.publisher, canonicalUrl: trimmed, licenseId: cur.licenseId, licenseUrl: cur.licenseUrl, licenseVersion: cur.licenseVersion, attribution: 'Pending canonical T0 OER rights verification for updated source URL.', rightsStatus: 'unknown' as const, rightsVerificationStatus: 'unverified_hold' as const, provenanceTier: 'T1' as const, licenseEvidenceDigest: CREATOR_TRACK_PENDING_EVIDENCE_DIGEST, rightsDependent: true as const }
          : { ...cur, canonicalUrl: nextUrl, rightsDependent: nextUrl !== null, attribution: 'Pending rights verification for updated source URL.', rightsStatus: 'unknown' as const, rightsVerificationStatus: 'unverified_hold' as const, provenanceTier: 'T1' as const }
        nextSources = [invalidated, ...prev.manifest.sources.slice(1)]
        if (cur.canonicalUrl) { const oldNorm = safeNormUrl(cur.canonicalUrl); nextAttribution = prev.manifest.attributionChain.map(a => (a.inherited ? a : { ...a, sourceCanonicalUrls: a.sourceCanonicalUrls.filter(u => safeNormUrl(u) !== oldNorm) })) }
      }
    }
    const nextDraft: CreatorTrackDraft = {
      ...prev, updatedAtMs: nowMs,
      manifest: { ...prev.manifest, title: patch.title ?? prev.manifest.title, subtitle: patch.subtitle ?? prev.manifest.subtitle, summary: patch.summary ?? prev.manifest.summary, cadence: { estimatedWeeks: clamp(patch.estimatedWeeks, prev.manifest.cadence.estimatedWeeks, L.minEstimatedWeeks, L.maxEstimatedWeeks), weeklyMinutes: clamp(patch.weeklyMinutes, prev.manifest.cadence.weeklyMinutes, L.minWeeklyMinutes, L.maxWeeklyMinutes), minimumDayMinutes: clamp(patch.minimumDayMinutes, prev.manifest.cadence.minimumDayMinutes, L.minDayMinutesFloor, L.minDayMinutesCeiling) }, sources: nextSources, attributionChain: nextAttribution },
    }
    localDraftOverride = nextDraft; publishedSuccessRevision.value = null; actionError.value = null; syncControllerState()
    if (lifecycle.value === 'ready') options.onDraftChange?.(nextDraft)
  }
  function removeHeldOutSources(): void {
    const nowMs = resolveDraftNowMs(); if (gatedActionsDisabled.value || !canForkAndPublish.value || lifecycle.value !== 'ready' || !workingDraft.value || nowMs === null) return
    const prev = workingDraft.value; const kept = prev.manifest.sources.filter(s => s.rightsVerificationStatus !== 'unverified_hold')
    if (kept.length === 0 || kept.length === prev.manifest.sources.length) return
    const fallbackAlias = kept[0]!.sourceAlias; const keptAliases = new Set(kept.map(s => s.sourceAlias))
    const removedUrls = new Set(prev.manifest.sources.filter(s => s.rightsVerificationStatus === 'unverified_hold' && s.canonicalUrl).map(s => safeNormUrl(s.canonicalUrl!)))
    const nextDraft: CreatorTrackDraft = {
      ...prev, updatedAtMs: nowMs,
      manifest: { ...prev.manifest, sources: kept, objectives: prev.manifest.objectives.map(o => ({ ...o, sourceAliases: o.sourceAliases.some(a => keptAliases.has(a)) ? o.sourceAliases.filter(a => keptAliases.has(a)) : [fallbackAlias] })), instructionalMaterials: prev.manifest.instructionalMaterials.map(m => ({ ...m, sourceAlias: keptAliases.has(m.sourceAlias) ? m.sourceAlias : fallbackAlias })), attributionChain: prev.manifest.attributionChain.map(a => (a.inherited ? a : { ...a, sourceCanonicalUrls: a.sourceCanonicalUrls.filter(u => !removedUrls.has(safeNormUrl(u))) })) },
    }
    localDraftOverride = nextDraft; publishedSuccessRevision.value = null; syncControllerState()
    if (lifecycle.value === 'ready') { statusMessage.value = 'Unverified candidate removed. Remaining track sources are T0 verified.'; liveAnnouncement.value = statusMessage.value; options.onDraftChange?.(nextDraft) }
  }
  function publishWorkingDraft(): PublishedCreatorTrackRevision | null {
    const nowMs = resolveAuthoritativeNowMs()
    if (nowMs === null) { if (!gatedActionsDisabled.value && canForkAndPublish.value && lifecycle.value === 'ready') actionError.value = 'Authoritative timestamp (nowMs) is required to publish an immutable revision.'; return null }
    if (publishDisabled.value || !workingDraft.value) return null
    const draft = workingDraft.value; const parsedId = readParsedIdentity()
    if (!parsedId.ok || (parsedId.explicit && (!parsedId.identity || draft.ownerWorkspaceRef !== parsedId.identity.workspaceRef))) return null
    const revNum = nextRevisionNumber.value; const authority = currentAuthority()
    const parentRevision = draft.forkLineage ? validatedRevisionsById.get(draft.forkLineage.parentTrackId) : undefined
    try {
      const published = buildPublishedRevision(draft, revNum, nowMs, authority, parentRevision)
      const projection = projectPublicCreatorTrack(published, { withdrawalAuthority: authority })
      localPublishedRevisions = [...localPublishedRevisions.filter(r => r.trackId !== published.trackId), published]
      localDraftOverride = { ...draft, basePublishedRevisionNumber: revNum, updatedAtMs: nowMs }
      publishedSuccessRevision.value = revNum; actionError.value = null; syncControllerState()
      statusMessage.value = `Published immutable revision v${revNum} under ${BUDDS_CREATOR_TRACK_SCHEMA_VERSION}. Private folders and Standard #20 rubrics were physically excluded.`
      liveAnnouncement.value = statusMessage.value; options.onPublish?.({ revision: published, projection, epoch: controllerEpoch.value })
      return published
    }
    catch (err) { actionError.value = err instanceof Error ? err.message : 'Unable to publish draft revision.'; return null }
  }

  function reconcileAuthoritativeLiveState(opts?: { readonly clearOptimisticDraft?: boolean; readonly refusalReason?: string | null; readonly refusalDetail?: string | null }): void {
    localPublishedRevisions = []; localEnrolledIds = new Set(); publishedSuccessRevision.value = null; statusMessage.value = ''
    if (opts?.clearOptimisticDraft) { localDraftOverride = null; replacementDraftActive = false }
    syncControllerState(); if (opts?.refusalReason) { actionError.value = opts.refusalDetail || opts.refusalReason; liveAnnouncement.value = actionError.value }
  }
  return {
    controllerEpoch: readonly(controllerEpoch), templateFingerprint: readonly(templateFingerprint), lifecycle: readonly(lifecycle), activeMode: readonly(activeMode), capabilities: readonly(capabilities),
    isEnabled, isCheckingAccess, canForkAndPublish, gatedActionsDisabled, enrollDisabled, forkDisabled, replaceDisabled, publishDisabled,
    isWithdrawn: readonly(isWithdrawn), suppressionTitle: readonly(suppressionTitle), suppressionNotice: readonly(suppressionNotice),
    withdrawnSourceCount: readonly(withdrawnSourceCount), inheritedWithdrawalTriggered: readonly(inheritedWithdrawalTriggered),
    unavailableReason: readonly(unavailableReason), unavailableMessage: readonly(unavailableMessage),
    disciplineFilter: readonly(disciplineFilter), availableDisciplines, projectedCatalog, filteredCatalog,
    selectedTrackId: readonly(selectedTrackId), activeTrack, activeEnrollment, isSelectedTrackEnrolled,
    workingDraft, draftRights, draftStandard20Violations, draftSchemaIssues, allowlistedPayloadJson: readonly(allowlistedPayloadJson),
    jsonPreviewUnavailableReason: readonly(jsonPreviewUnavailableReason), showJsonPreview: readonly(showJsonPreview), nextRevisionNumber,
    publishedSuccessRevision: readonly(publishedSuccessRevision), statusMessage: readonly(statusMessage), actionError: readonly(actionError), liveAnnouncement: readonly(liveAnnouncement),
    setMode, setDisciplineFilter, selectTrack, browseVerifiedTracks, enrollSelectedTrack, forkSelectedTrack,
    startBlankDraft, openReplacementDraft, updateDraftField, removeHeldOutSources, toggleJsonPreview, publishWorkingDraft, reconcileAuthoritativeLiveState,
  }
}
