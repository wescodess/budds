import { v } from 'convex/values'
import { internal } from './_generated/api'
import type { Doc, Id } from './_generated/dataModel'
import {
  internalMutation,
  internalQuery,
  mutation,
  query,
  type MutationCtx,
  type QueryCtx,
} from './lib/pilotSpaceFunctions'
import { hasLearnV2Access, requireLearnV2MutationAccess, requireLearnV2QueryAccess } from './lib/learnV2Access'
import { canDeliverSource, ensurePhaseGProvenanceBackfilled, isRightsGrantWithdrawn, sourceContentKey, sourceRepresentationRightsKey, sourceRightsKey } from './lib/learnPhaseGSourceAuthority'
import { ensurePhaseGDownstreamLessonProvenanceBackfilled } from './lib/learnPhaseGDownstreamAuthority'
import { hasAccountDeletionTombstone } from './lib/accountDeletionTombstone'
import {
  HAS_PHASE_G_CAPABILITIES,
  LEARN_PHASE_G_CAPABILITIES,
  LEARN_PHASE_G_PROVENANCE_POLICY_VERSION,
  LEARN_PHASE_G_STORAGE_VERSION,
} from '../shared/learn-phase-g-capabilities'
import {
  assertPromotableToT0,
  buildT2OrientationBlock,
  canonicalizeDiscoveryUrl,
  deriveCanonicalRightsUrl,
  T2_REQUIRED_LABEL,
} from '../shared/learn-phase-g-discovery'
import {
  assertOrdinaryOwnerScope,
  computeOpaquePublicSourceId,
  hasOpenAssessmentTest,
  isFolderlessSourceWithdrawn,
} from './learnPhaseGSearch'

const MAX_TITLE_CHARS = 200
const MAX_FOCUS_CHARS = 400
const MAX_REFLECTION_CHARS = 4_000
const MAX_CLIENT_DRAFT_KEY_CHARS = 128
const MAX_FOLDERLESS_SOURCES_PER_VOID = 12
const PUBLIC_SOURCE_ID_PATTERN = /^cand:[a-f0-9]{16}$/u
const VERIFIED_BLOCK_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/u
const SHA256_PATTERN = /^sha256:[a-f0-9]{64}$/u

export const folderlessFamiliarityValidator = v.union(
  v.literal('First time seeing this'),
  v.literal('Heard the terms'),
  v.literal('Applying in class'),
)

export const folderlessStageValidator = v.union(
  v.literal('empty'),
  v.literal('discovery'),
  v.literal('lesson'),
  v.literal('not-measurable'),
  v.literal('recovery'),
)

export type FolderlessFamiliarity =
  | 'First time seeing this'
  | 'Heard the terms'
  | 'Applying in class'

function isEmptyKbEnabled(): boolean {
  return HAS_PHASE_G_CAPABILITIES && LEARN_PHASE_G_CAPABILITIES.discoveryWaterfall
}

function normalizeText(value: string, maxChars: number, label: string, allowEmpty = false): string {
  const cleaned = value.normalize('NFKC').replace(/\s+/gu, ' ').trim()
  if (!allowEmpty && cleaned.length === 0) {
    throw new Error(`${label} must not be blank`)
  }
  if (cleaned.length > maxChars) {
    throw new Error(`${label} must not exceed ${maxChars} characters`)
  }
  return cleaned
}

function normalizeReflection(value: string): string {
  const cleaned = value.normalize('NFKC').trim()
  if (cleaned.length > MAX_REFLECTION_CHARS) {
    throw new Error(`Reflection must not exceed ${MAX_REFLECTION_CHARS} characters`)
  }
  return cleaned
}

function assertPositiveRevision(value: number, label: string): void {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new Error(`Invalid ${label}`)
  }
}

async function assertOrdinaryEmptyKbAccess(ctx: QueryCtx | MutationCtx, tokenIdentifier: string): Promise<void> {
  await assertOrdinaryOwnerScope(ctx, tokenIdentifier)
}

async function resolvePublicSourceId(source: Doc<'phaseGFolderlessSources'>): Promise<string> {
  if (typeof source.publicSourceId === 'string' && PUBLIC_SOURCE_ID_PATTERN.test(source.publicSourceId)) {
    return source.publicSourceId
  }
  const rawLocator = typeof source.canonicalUrl === 'string'
    ? source.canonicalUrl
    : (typeof source.publicLocator === 'string' ? source.publicLocator : '')
  const canonical = canonicalizeDiscoveryUrl(rawLocator) ?? rawLocator
  const contentHash = typeof source.verifiedContentHash === 'string' ? source.verifiedContentHash : ''
  return await computeOpaquePublicSourceId(canonical, contentHash)
}

/**
 * A8 / F2: Owner personal-export allowlist projections for folderless Void tables.
 * Survives capability rollback; strictly omits raw internal `sourceKey`,
 * omits excerpts withdrawn due to `rightsStatus === 'prohibited'`, and
 * redacts study content (`exploratoryReflection`, `verifiedExcerpt`) while
 * an assessment is open.
 */
export function projectFolderlessVoidForOwnerExport(
  row: Doc<'phaseGFolderlessVoids'>,
  options: { openAssessmentActive?: boolean } = {},
) {
  const openAssessmentActive = options.openAssessmentActive === true
  const hasReflection = row.exploratoryReflection !== undefined && row.exploratoryReflection !== null
  return {
    _id: row._id,
    _creationTime: row._creationTime,
    title: row.title,
    familiarity: row.familiarity,
    focus: row.focus,
    stage: row.stage,
    status: row.status,
    intentRevision: row.intentRevision ?? 1,
    ...(!openAssessmentActive && hasReflection
      ? { exploratoryReflection: row.exploratoryReflection }
      : {}),
    ...(row.reflectionUpdatedAt !== undefined && row.reflectionUpdatedAt !== null
      ? { reflectionUpdatedAt: row.reflectionUpdatedAt }
      : {}),
    ...(openAssessmentActive && hasReflection
      ? { reflectionRedactedForAssessment: true as const }
      : {}),
    revision: row.revision,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

export async function projectFolderlessSourceForOwnerExport(
  row: Doc<'phaseGFolderlessSources'>,
  options: { openAssessmentActive?: boolean, canonicallyWithdrawn?: boolean } = {},
) {
  const openAssessmentActive = options.openAssessmentActive === true
  const publicSourceId = await resolvePublicSourceId(row)
  const withdrawn = row.rightsStatus !== 'permitted' || options.canonicallyWithdrawn === true
  const hasExcerpt = row.verifiedExcerpt !== undefined && row.verifiedExcerpt !== null
  return {
    _id: row._id,
    _creationTime: row._creationTime,
    folderlessVoidId: row.folderlessVoidId,
    publicSourceId,
    tier: withdrawn ? 'T1' : row.tier,
    originalTier: row.originalTier,
    title: row.title,
    displayHost: row.displayHost,
    publicLocator: deriveCanonicalRightsUrl(row.publicLocator) ?? row.publicLocator,
    attribution: row.attribution,
    ...(row.publisher ? { publisher: row.publisher } : {}),
    ...(row.license ? { license: row.license } : {}),
    ...(row.licenseUrl ? { licenseUrl: row.licenseUrl } : {}),
    rightsStatus: withdrawn ? ('prohibited' as const) : row.rightsStatus,
    ...(row.rightsProvenance ? { rightsProvenance: row.rightsProvenance } : {}),
    verifiedContentType: row.verifiedContentType,
    ...(withdrawn || openAssessmentActive || !hasExcerpt
      ? {}
      : { verifiedExcerpt: row.verifiedExcerpt }),
    ...(openAssessmentActive && !withdrawn && hasExcerpt
      ? { excerptRedactedForAssessment: true as const }
      : {}),
    hasEntailmentVerifiedT0Block: withdrawn ? false : Boolean(row.hasEntailmentVerifiedT0Block),
    ...(row.promotedAt !== undefined && row.promotedAt !== null && !withdrawn
      ? { promotedAt: row.promotedAt }
      : {}),
    revision: row.revision,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

async function projectFolderlessWorkspace(
  voidRow: Doc<'phaseGFolderlessVoids'>,
  sources: Doc<'phaseGFolderlessSources'>[],
  options: {
    openAssessmentActive?: boolean
    withdrawnIds: ReadonlySet<Id<'phaseGFolderlessSources'>>
  },
) {
  const openAssessmentActive = options.openAssessmentActive === true
  const currentIntentRevision = voidRow.intentRevision ?? 1
  const isSourceWithdrawn = (source: Doc<'phaseGFolderlessSources'>) => options.withdrawnIds.has(source._id)
  // A13: Only project sources bound to the current intentRevision (or already-accepted T0).
  const activeSources = sources.filter(source =>
    source.intentRevision === undefined
    || source.intentRevision === currentIntentRevision
    || source.tier === 'T0')

  const sortedSources = [...activeSources].sort((a, b) => {
    const tierA = isSourceWithdrawn(a) ? 'T1' : a.tier
    const tierB = isSourceWithdrawn(b) ? 'T1' : b.tier
    if (tierA !== tierB) return tierA === 'T0' ? -1 : 1
    return a.createdAt - b.createdAt
  })

  // A5 & #845: Prohibited or canonically withdrawn sources NEVER count as authoritative T0 or entailment-verified.
  const validT0Sources = sortedSources.filter(source => source.tier === 'T0' && !isSourceWithdrawn(source))
  const authoritativeT0SourceIds = validT0Sources.map(source => source._id)
  const authoritativeT0PublicSourceIds = await Promise.all(validT0Sources.map(resolvePublicSourceId))
  const candidateT1Count = sortedSources.filter(source => source.tier === 'T1' && !isSourceWithdrawn(source)).length
  const hasEntailmentVerifiedT0Block = validT0Sources.some(
    source => source.hasEntailmentVerifiedT0Block === true,
  )
  // ADR-0009: mastery measurement strictly requires at least one server-verified
  // accepted T0 source backing an entailment-verified T0 teaching block.
  const masteryMeasurementAllowed = authoritativeT0SourceIds.length > 0 && hasEntailmentVerifiedT0Block

  const projectedSources = await Promise.all(
    sortedSources.map(async (source) => {
      const publicSourceId = await resolvePublicSourceId(source)
      const withdrawn = isSourceWithdrawn(source)
      const redactExcerpt = withdrawn || openAssessmentActive
      return {
        id: source._id,
        // A9: Stable opaque learner handle (`cand:...`) — NEVER raw provider `sourceKey`!
        publicSourceId,
        tier: withdrawn ? ('T1' as const) : source.tier,
        originalTier: source.originalTier,
        canUndo: !withdrawn && source.tier === 'T0' && source.originalTier === 'T1',
        title: source.title,
        displayHost: source.displayHost,
        publicLocator: deriveCanonicalRightsUrl(source.publicLocator) ?? source.publicLocator,
        attribution: source.attribution,
        ...(source.publisher ? { publisher: source.publisher } : {}),
        ...(source.license ? { license: source.license } : {}),
        ...(source.licenseUrl ? { licenseUrl: source.licenseUrl } : {}),
        rightsStatus: withdrawn ? ('prohibited' as const) : source.rightsStatus,
        ...(source.rightsProvenance ? { rightsProvenance: source.rightsProvenance } : {}),
        verifiedContentType: source.verifiedContentType,
        // A4, A5 & #845: Omit/redact excerpt during an open assessment OR after canonical rights withdrawal.
        verifiedExcerpt: redactExcerpt ? '' : source.verifiedExcerpt,
        ...(withdrawn ? { rightsWithdrawn: true as const } : {}),
        ...(openAssessmentActive ? { excerptRedactedForAssessment: true as const } : {}),
        hasEntailmentVerifiedT0Block: withdrawn ? false : source.hasEntailmentVerifiedT0Block,
        promotedAt: withdrawn ? null : (source.promotedAt ?? null),
        intentRevision: source.intentRevision ?? currentIntentRevision,
        revision: source.revision,
      }
    }),
  )

  const hasReflection = Boolean(voidRow.exploratoryReflection)
  const allowLabelledT2Teaching = !openAssessmentActive
    && (
      (authoritativeT0SourceIds.length === 0 && candidateT1Count === 0)
      || voidRow.stage === 'not-measurable'
      || voidRow.stage === 'recovery'
    )
  const t2OrientationBlock = allowLabelledT2Teaching
    ? buildT2OrientationBlock({
        topicTitle: voidRow.title,
        focus: voidRow.focus,
        familiarity: voidRow.familiarity,
      })
    : null

  return {
    voidId: voidRow._id,
    revision: voidRow.revision,
    intentRevision: currentIntentRevision,
    lastDiscoveryIntentRevision: voidRow.lastDiscoveryIntentRevision ?? null,
    stage: voidRow.stage,
    status: voidRow.status,
    intent: {
      title: voidRow.title,
      familiarity: voidRow.familiarity,
      focus: voidRow.focus,
    },
    exploratoryReflection: openAssessmentActive ? '' : (voidRow.exploratoryReflection ?? ''),
    ...(openAssessmentActive && hasReflection ? { reflectionRedactedForAssessment: true as const } : {}),
    reflectionUpdatedAt: voidRow.reflectionUpdatedAt ?? null,
    sources: projectedSources,
    allowLabelledT2Teaching,
    t2OrientationBlock,
    provenance: {
      policyVersion: LEARN_PHASE_G_PROVENANCE_POLICY_VERSION,
      acceptedT0Count: authoritativeT0SourceIds.length,
      candidateT1Count,
      authoritativeT0SourceIds,
      authoritativeT0PublicSourceIds,
      hasEntailmentVerifiedT0Block,
      masteryMeasurementAllowed,
      canAwardMastery: masteryMeasurementAllowed,
      t2Label: T2_REQUIRED_LABEL,
    },
    createdAt: voidRow.createdAt,
    updatedAt: voidRow.updatedAt,
  }
}

async function loadWorkspace(
  ctx: QueryCtx | MutationCtx,
  tokenIdentifier: string,
  voidRow: Doc<'phaseGFolderlessVoids'>,
  options: { openAssessmentActive?: boolean } = {},
) {
  const sources = await ctx.db
    .query('phaseGFolderlessSources')
    .withIndex('by_userId_and_folderlessVoidId', q => q
      .eq('userId', tokenIdentifier)
      .eq('folderlessVoidId', voidRow._id))
    .take(MAX_FOLDERLESS_SOURCES_PER_VOID)

  const withdrawnIds = new Set<Id<'phaseGFolderlessSources'>>()
  for (const source of sources) {
    if (await isFolderlessSourceWithdrawn(ctx, source)) withdrawnIds.add(source._id)
  }
  const openAssessmentActive = options.openAssessmentActive
    ?? await hasOpenAssessmentTest(ctx, tokenIdentifier, Date.now())
  return await projectFolderlessWorkspace(voidRow, sources, {
    openAssessmentActive,
    withdrawnIds,
  })
}

async function resolveOwnedFolderlessSource(
  ctx: QueryCtx | MutationCtx,
  args: {
    tokenIdentifier: string
    folderlessVoidId: Id<'phaseGFolderlessVoids'>
    sourceId?: Id<'phaseGFolderlessSources'>
    publicSourceId?: string
  },
): Promise<Doc<'phaseGFolderlessSources'> | null> {
  if (args.sourceId) {
    const byId = await ctx.db.get(args.sourceId)
    if (!byId || byId.userId !== args.tokenIdentifier || byId.folderlessVoidId !== args.folderlessVoidId) {
      return null
    }
    if (args.publicSourceId !== undefined) {
      const resolvedPublicId = await resolvePublicSourceId(byId)
      if (resolvedPublicId !== args.publicSourceId.trim()) return null
    }
    return byId
  }
  if (args.publicSourceId) {
    const cleaned = args.publicSourceId.trim()
    if (!PUBLIC_SOURCE_ID_PATTERN.test(cleaned)) return null
    const indexed = await ctx.db
      .query('phaseGFolderlessSources')
      .withIndex('by_userId_and_folderlessVoidId_and_publicSourceId', q => q
        .eq('userId', args.tokenIdentifier)
        .eq('folderlessVoidId', args.folderlessVoidId)
        .eq('publicSourceId', cleaned))
      .unique()
    if (indexed) return indexed
    const candidates = await ctx.db
      .query('phaseGFolderlessSources')
      .withIndex('by_userId_and_folderlessVoidId', q => q
        .eq('userId', args.tokenIdentifier)
        .eq('folderlessVoidId', args.folderlessVoidId))
      .take(MAX_FOLDERLESS_SOURCES_PER_VOID)
    for (const candidate of candidates) {
      if (await resolvePublicSourceId(candidate) === cleaned) return candidate
    }
  }
  return null
}

/**
 * Creates or resumes a folderless first-lesson Void with persisted editable
 * intent (`title`, `familiarity`, `focus`) ready for #831 (`EmptyKbCreateEntry.vue`).
 * Short-circuits with ZERO DB reads when `HAS_PHASE_G_CAPABILITIES === false`.
 */
export const createOrResumeFolderlessVoid = mutation({
  args: {
    folderlessVoidId: v.optional(v.id('phaseGFolderlessVoids')),
    clientDraftKey: v.optional(v.string()),
    title: v.string(),
    familiarity: folderlessFamiliarityValidator,
    focus: v.string(),
  },
  handler: async (ctx, args) => {
    if (!isEmptyKbEnabled()) {
      return {
        enabled: false as const,
        reason: 'phase_g_disabled' as const,
        voidId: null,
        created: false as const,
        revision: null,
        workspace: null,
      }
    }

    const tokenIdentifier = await requireLearnV2MutationAccess(ctx)
    await assertOrdinaryEmptyKbAccess(ctx, tokenIdentifier)
    if (await hasAccountDeletionTombstone(ctx, tokenIdentifier)) {
      throw new Error('Account deletion is in progress')
    }

    const title = normalizeText(args.title, MAX_TITLE_CHARS, 'Void title')
    const focus = normalizeText(args.focus, MAX_FOCUS_CHARS, 'Void focus', true)
    const clientDraftKey = args.clientDraftKey?.trim()
      ? normalizeText(args.clientDraftKey, MAX_CLIENT_DRAFT_KEY_CHARS, 'Client draft key')
      : undefined
    const now = Date.now()

    if (args.folderlessVoidId) {
      const existing = await ctx.db.get(args.folderlessVoidId)
      if (!existing || existing.userId !== tokenIdentifier || existing.status !== 'active') {
        throw new Error('Folderless Void not found')
      }
      const workspace = await loadWorkspace(ctx, tokenIdentifier, existing)
      return {
        enabled: true as const,
        voidId: existing._id,
        created: false as const,
        revision: existing.revision,
        workspace,
      }
    }

    if (clientDraftKey) {
      const existingByKey = await ctx.db
        .query('phaseGFolderlessVoids')
        .withIndex('by_userId_and_clientDraftKey', q => q
          .eq('userId', tokenIdentifier)
          .eq('clientDraftKey', clientDraftKey))
        .first()
      if (existingByKey && existingByKey.status === 'active') {
        const workspace = await loadWorkspace(ctx, tokenIdentifier, existingByKey)
        return {
          enabled: true as const,
          voidId: existingByKey._id,
          created: false as const,
          revision: existingByKey.revision,
          workspace,
        }
      }
    }

    const voidId = await ctx.db.insert('phaseGFolderlessVoids', {
      storageVersion: LEARN_PHASE_G_STORAGE_VERSION,
      userId: tokenIdentifier,
      ...(clientDraftKey ? { clientDraftKey } : {}),
      title,
      familiarity: args.familiarity,
      focus,
      stage: 'empty',
      intentRevision: 1,
      status: 'active',
      revision: 1,
      createdAt: now,
      updatedAt: now,
    })
    // M3 & A8: Stamp distinct sticky `hasPhaseGFolderlessRecords` marker on users
    // (NOT `hasPhaseGSearchRecords`), surviving rollback cleanly.
    const ownerRow = await ctx.db
      .query('users')
      .withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', tokenIdentifier))
      .unique()
    if (ownerRow && ownerRow.hasPhaseGFolderlessRecords !== true) {
      await ctx.db.patch(ownerRow._id, { hasPhaseGFolderlessRecords: true })
    }
    const created = await ctx.db.get(voidId)
    if (!created) throw new Error('Folderless Void unavailable')
    const workspace = await loadWorkspace(ctx, tokenIdentifier, created)
    return {
      enabled: true as const,
      voidId,
      created: true as const,
      revision: created.revision,
      workspace,
    }
  },
})

/**
 * Persists editable intent (`title`, `familiarity`, `focus`) on an owned
 * folderless Void with optimistic revision checking so edits survive reload.
 * Short-circuits with ZERO DB reads when `HAS_PHASE_G_CAPABILITIES === false`.
 */
export const updateFolderlessVoidIntent = mutation({
  args: {
    folderlessVoidId: v.id('phaseGFolderlessVoids'),
    expectedRevision: v.number(),
    title: v.string(),
    familiarity: folderlessFamiliarityValidator,
    focus: v.string(),
  },
  handler: async (ctx, args) => {
    if (!isEmptyKbEnabled()) {
      return {
        enabled: false as const,
        reason: 'phase_g_disabled' as const,
        voidId: null,
        revision: null,
        workspace: null,
      }
    }

    const tokenIdentifier = await requireLearnV2MutationAccess(ctx)
    await assertOrdinaryEmptyKbAccess(ctx, tokenIdentifier)
    if (await hasAccountDeletionTombstone(ctx, tokenIdentifier)) {
      throw new Error('Account deletion is in progress')
    }
    assertPositiveRevision(args.expectedRevision, 'Folderless Void revision')

    const title = normalizeText(args.title, MAX_TITLE_CHARS, 'Void title')
    const focus = normalizeText(args.focus, MAX_FOCUS_CHARS, 'Void focus', true)

    const existing = await ctx.db.get(args.folderlessVoidId)
    if (!existing || existing.userId !== tokenIdentifier || existing.status !== 'active') {
      throw new Error('Folderless Void not found')
    }
    if (existing.revision !== args.expectedRevision) {
      throw new Error('Folderless Void revision conflict')
    }

    const now = Date.now()
    const nextRevision = existing.revision + 1
    const currentIntentRevision = existing.intentRevision ?? 1
    const topicOrFocusChanged = title !== existing.title || focus !== existing.focus
    const nextIntentRevision = topicOrFocusChanged ? currentIntentRevision + 1 : currentIntentRevision

    // A13: When topic or focus changes, invalidate prior-topic discovery state
    // (reset stage to 'empty' and purge stale unpromoted T1 discovery candidates).
    if (topicOrFocusChanged) {
      const priorSources = await ctx.db
        .query('phaseGFolderlessSources')
        .withIndex('by_userId_and_folderlessVoidId', q => q
          .eq('userId', tokenIdentifier)
          .eq('folderlessVoidId', existing._id))
        .take(MAX_FOLDERLESS_SOURCES_PER_VOID)
      for (const prior of priorSources) {
        if (prior.tier === 'T1') {
          await ctx.db.delete(prior._id)
        }
      }
    }

    await ctx.db.patch(existing._id, {
      title,
      familiarity: args.familiarity,
      focus,
      intentRevision: nextIntentRevision,
      ...(topicOrFocusChanged ? { stage: 'empty' as const, lastDiscoveryIntentRevision: undefined } : {}),
      revision: nextRevision,
      updatedAt: now,
    })

    const updated = await ctx.db.get(existing._id)
    if (!updated) throw new Error('Folderless Void unavailable')
    const workspace = await loadWorkspace(ctx, tokenIdentifier, updated)
    return {
      enabled: true as const,
      voidId: updated._id,
      revision: nextRevision,
      intentRevision: nextIntentRevision,
      workspace,
    }
  },
})

/**
 * Loads persisted intent, discovered T1 & accepted T0 candidates, reflection
 * note, and authoritative T0 provenance state for a folderless Void.
 * Short-circuits with ZERO DB reads when `HAS_PHASE_G_CAPABILITIES === false`.
 */
export const getFolderlessVoidWorkspace = query({
  args: {
    folderlessVoidId: v.optional(v.id('phaseGFolderlessVoids')),
    clientDraftKey: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    if (!isEmptyKbEnabled()) {
      return {
        enabled: false as const,
        reason: 'phase_g_disabled' as const,
        workspace: null,
      }
    }

    const tokenIdentifier = await requireLearnV2QueryAccess(ctx)
    await assertOrdinaryEmptyKbAccess(ctx, tokenIdentifier)
    if (await hasAccountDeletionTombstone(ctx, tokenIdentifier)) {
      throw new Error('Account deletion is in progress')
    }

    let voidRow: Doc<'phaseGFolderlessVoids'> | null = null
    if (args.folderlessVoidId) {
      const found = await ctx.db.get(args.folderlessVoidId)
      if (found && found.userId === tokenIdentifier && found.status === 'active') {
        voidRow = found
      }
    }
    else if (args.clientDraftKey?.trim()) {
      const key = normalizeText(args.clientDraftKey, MAX_CLIENT_DRAFT_KEY_CHARS, 'Client draft key')
      const found = await ctx.db
        .query('phaseGFolderlessVoids')
        .withIndex('by_userId_and_clientDraftKey', q => q
          .eq('userId', tokenIdentifier)
          .eq('clientDraftKey', key))
        .first()
      if (found && found.status === 'active') {
        voidRow = found
      }
    }
    else {
      voidRow = await ctx.db
        .query('phaseGFolderlessVoids')
        .withIndex('by_userId_and_status', q => q
          .eq('userId', tokenIdentifier)
          .eq('status', 'active'))
        .order('desc')
        .first()
    }

    if (!voidRow) {
      return {
        enabled: true as const,
        workspace: null,
      }
    }

    // A4: Guard excerpt projection during a live open assessment!
    const openAssessmentActive = await hasOpenAssessmentTest(ctx, tokenIdentifier, Date.now())
    const workspace = await loadWorkspace(ctx, tokenIdentifier, voidRow, { openAssessmentActive })
    return {
      enabled: true as const,
      workspace,
    }
  },
})

/**
 * Persists explicit learner acceptance promoting a verified T1 discovered
 * source to T0 and returns server-verified T0 provenance state.
 * ADR-0009: T2 model knowledge is strictly non-promotable.
 * Short-circuits with ZERO DB reads when `HAS_PHASE_G_CAPABILITIES === false`.
 */
export const promoteDiscoveredSourceToT0 = mutation({
  args: {
    folderlessVoidId: v.id('phaseGFolderlessVoids'),
    sourceId: v.optional(v.id('phaseGFolderlessSources')),
    publicSourceId: v.optional(v.string()),
    expectedSourceRevision: v.number(),
    declaredTier: v.optional(v.union(v.literal('T0'), v.literal('T1'), v.literal('T2'))),
  },
  handler: async (ctx, args) => {
    if (!isEmptyKbEnabled()) {
      return {
        enabled: false as const,
        reason: 'phase_g_disabled' as const,
        promoted: false as const,
        workspace: null,
      }
    }

    const tokenIdentifier = await requireLearnV2MutationAccess(ctx)
    await assertOrdinaryEmptyKbAccess(ctx, tokenIdentifier)
    if (await hasAccountDeletionTombstone(ctx, tokenIdentifier)) {
      throw new Error('Account deletion is in progress')
    }
    assertPositiveRevision(args.expectedSourceRevision, 'Source revision')
    if (!args.sourceId && !args.publicSourceId) {
      throw new Error('Either sourceId or publicSourceId is required')
    }

    if (args.declaredTier !== undefined) {
      assertPromotableToT0(args.declaredTier)
    }

    const now = Date.now()
    if (await hasOpenAssessmentTest(ctx, tokenIdentifier, now)) {
      throw new Error('Cannot accept new study sources while an assessment is open')
    }

    const [voidRow, sourceRow] = await Promise.all([
      ctx.db.get(args.folderlessVoidId),
      resolveOwnedFolderlessSource(ctx, {
        tokenIdentifier,
        folderlessVoidId: args.folderlessVoidId,
        sourceId: args.sourceId,
        publicSourceId: args.publicSourceId,
      }),
    ])
    if (!voidRow || voidRow.userId !== tokenIdentifier || voidRow.status !== 'active') {
      throw new Error('Folderless Void not found')
    }
    if (!sourceRow) {
      throw new Error('Discovered source not found')
    }
    if (sourceRow.revision !== args.expectedSourceRevision) {
      throw new Error('Discovered source revision conflict')
    }
    // A5 & #845: Prohibited or canonically withdrawn sources can never be promoted to T0.
    if (await isFolderlessSourceWithdrawn(ctx, sourceRow)) {
      throw new Error('Source rights are prohibited and cannot be promoted to T0')
    }

    assertPromotableToT0(sourceRow.tier)
    if (!sourceRow.verifiedContentHash.trim() || !sourceRow.verifiedExcerpt.trim()) {
      throw new Error('Source lacks verified publisher evidence required for T0 promotion')
    }

    const publicSourceId = await resolvePublicSourceId(sourceRow)
    const nextSourceRevision = sourceRow.revision + 1
    const nextVoidRevision = voidRow.revision + 1
    await ctx.db.patch(sourceRow._id, {
      tier: 'T0',
      publicSourceId,
      promotedAt: now,
      hasEntailmentVerifiedT0Block: false,
      verifiedTeachingBlockId: undefined,
      verifiedBlockAt: undefined,
      revision: nextSourceRevision,
      updatedAt: now,
    })
    await ctx.db.patch(voidRow._id, {
      revision: nextVoidRevision,
      updatedAt: now,
    })
    await ctx.scheduler.runAfter(
      0,
      internal.learnPhaseGDiscoveryAction.verifyPromotedFolderlessSourceBlock,
      {
        tokenIdentifier,
        folderlessVoidId: voidRow._id,
        sourceId: sourceRow._id,
        publicSourceId,
        expectedSourceRevision: nextSourceRevision,
        expectedContentHash: sourceRow.verifiedContentHash,
      },
    )

    const updatedVoid = await ctx.db.get(voidRow._id)
    if (!updatedVoid) throw new Error('Folderless Void unavailable')
    const workspace = await loadWorkspace(ctx, tokenIdentifier, updatedVoid)
    return {
      enabled: true as const,
      promoted: true as const,
      sourceId: sourceRow._id,
      publicSourceId,
      sourceRevision: nextSourceRevision,
      voidRevision: nextVoidRevision,
      workspace,
    }
  },
})

/**
 * Reverses a T1 -> T0 promotion back to T1 and returns updated server-verified
 * T0 provenance state.
 * Short-circuits with ZERO DB reads when `HAS_PHASE_G_CAPABILITIES === false`.
 */
export const undoDiscoveredSourcePromotion = mutation({
  args: {
    folderlessVoidId: v.id('phaseGFolderlessVoids'),
    sourceId: v.optional(v.id('phaseGFolderlessSources')),
    publicSourceId: v.optional(v.string()),
    expectedSourceRevision: v.number(),
  },
  handler: async (ctx, args) => {
    if (!isEmptyKbEnabled()) {
      return {
        enabled: false as const,
        reason: 'phase_g_disabled' as const,
        undone: false as const,
        workspace: null,
      }
    }

    const tokenIdentifier = await requireLearnV2MutationAccess(ctx)
    await assertOrdinaryEmptyKbAccess(ctx, tokenIdentifier)
    if (await hasAccountDeletionTombstone(ctx, tokenIdentifier)) {
      throw new Error('Account deletion is in progress')
    }
    assertPositiveRevision(args.expectedSourceRevision, 'Source revision')
    if (!args.sourceId && !args.publicSourceId) {
      throw new Error('Either sourceId or publicSourceId is required')
    }

    const now = Date.now()
    if (await hasOpenAssessmentTest(ctx, tokenIdentifier, now)) {
      throw new Error('Cannot modify accepted study sources while an assessment is open')
    }

    const [voidRow, sourceRow] = await Promise.all([
      ctx.db.get(args.folderlessVoidId),
      resolveOwnedFolderlessSource(ctx, {
        tokenIdentifier,
        folderlessVoidId: args.folderlessVoidId,
        sourceId: args.sourceId,
        publicSourceId: args.publicSourceId,
      }),
    ])
    if (!voidRow || voidRow.userId !== tokenIdentifier || voidRow.status !== 'active') {
      throw new Error('Folderless Void not found')
    }
    if (!sourceRow) {
      throw new Error('Discovered source not found')
    }
    if (sourceRow.revision !== args.expectedSourceRevision) {
      throw new Error('Discovered source revision conflict')
    }
    if (sourceRow.tier !== 'T0' || sourceRow.originalTier !== 'T1') {
      throw new Error('Only promoted T1 sources can undo T0 acceptance')
    }

    const publicSourceId = await resolvePublicSourceId(sourceRow)
    const nextSourceRevision = sourceRow.revision + 1
    const nextVoidRevision = voidRow.revision + 1
    await ctx.db.patch(sourceRow._id, {
      tier: 'T1',
      publicSourceId,
      promotedAt: undefined,
      hasEntailmentVerifiedT0Block: false,
      verifiedTeachingBlockId: undefined,
      verifiedBlockAt: undefined,
      revision: nextSourceRevision,
      updatedAt: now,
    })
    await ctx.db.patch(voidRow._id, {
      revision: nextVoidRevision,
      updatedAt: now,
    })

    const updatedVoid = await ctx.db.get(voidRow._id)
    if (!updatedVoid) throw new Error('Folderless Void unavailable')
    const workspace = await loadWorkspace(ctx, tokenIdentifier, updatedVoid)
    return {
      enabled: true as const,
      undone: true as const,
      sourceId: sourceRow._id,
      publicSourceId,
      sourceRevision: nextSourceRevision,
      voidRevision: nextVoidRevision,
      workspace,
    }
  },
})

/**
 * Persists the learner's exploratory reflection note on a folderless Void.
 * Never awards mastery or writes assessment evidence (ADR-0009).
 * Short-circuits with ZERO DB reads when `HAS_PHASE_G_CAPABILITIES === false`.
 */
export const saveFolderlessReflection = mutation({
  args: {
    folderlessVoidId: v.id('phaseGFolderlessVoids'),
    expectedRevision: v.number(),
    reflection: v.string(),
  },
  handler: async (ctx, args) => {
    if (!isEmptyKbEnabled()) {
      return {
        enabled: false as const,
        reason: 'phase_g_disabled' as const,
        saved: false as const,
        workspace: null,
      }
    }

    const tokenIdentifier = await requireLearnV2MutationAccess(ctx)
    await assertOrdinaryEmptyKbAccess(ctx, tokenIdentifier)
    if (await hasAccountDeletionTombstone(ctx, tokenIdentifier)) {
      throw new Error('Account deletion is in progress')
    }
    assertPositiveRevision(args.expectedRevision, 'Folderless Void revision')

    const reflection = normalizeReflection(args.reflection)
    const voidRow = await ctx.db.get(args.folderlessVoidId)
    if (!voidRow || voidRow.userId !== tokenIdentifier || voidRow.status !== 'active') {
      throw new Error('Folderless Void not found')
    }
    if (voidRow.revision !== args.expectedRevision) {
      throw new Error('Folderless Void revision conflict')
    }

    const now = Date.now()
    const nextRevision = voidRow.revision + 1
    await ctx.db.patch(voidRow._id, {
      exploratoryReflection: reflection,
      reflectionUpdatedAt: now,
      revision: nextRevision,
      updatedAt: now,
    })

    const updatedVoid = await ctx.db.get(voidRow._id)
    if (!updatedVoid) throw new Error('Folderless Void unavailable')
    const workspace = await loadWorkspace(ctx, tokenIdentifier, updatedVoid)
    return {
      enabled: true as const,
      saved: true as const,
      voidId: updatedVoid._id,
      revision: nextRevision,
      reflection,
      reflectionUpdatedAt: now,
      workspace,
    }
  },
})

/**
 * Internal persistence helper for folderless discovered T1 candidates.
 * Production discovery persists candidates ATOMICALLY inside
 * `learnPhaseGSearch.commitDiscoveryDeliveryAuthority` (A4). This helper
 * enforces the same live pilot, entitlement, tombstone, open-assessment,
 * canonical-URL+hash deduplication, opaque `publicSourceId`, and
 * `intentRevision` binding guarantees.
 */
export const recordFolderlessDiscoveredCandidates = internalMutation({
  args: {
    tokenIdentifier: v.string(),
    folderlessVoidId: v.id('phaseGFolderlessVoids'),
    expectedVoidRevision: v.number(),
    stage: folderlessStageValidator,
    candidates: v.array(v.object({
      sourceKey: v.optional(v.string()),
      canonicalUrl: v.optional(v.string()),
      rightsRevision: v.optional(v.number()),
      grants: v.optional(v.array(v.object({ key: v.string(), revision: v.number(), pathOnly: v.optional(v.literal(true)) }))),
      title: v.string(),
      publicLocator: v.string(),
      attribution: v.string(),
      publisher: v.optional(v.string()),
      license: v.optional(v.string()),
      licenseUrl: v.optional(v.string()),
      rightsStatus: v.union(v.literal('permitted'), v.literal('unknown')),
      rightsProvenance: v.optional(v.union(v.literal('link_license'), v.literal('html_license'), v.literal('none'))),
      verifiedContentHash: v.string(),
      verifiedContentType: v.union(v.literal('text/html'), v.literal('text/plain'), v.literal('application/pdf')),
      verifiedExcerpt: v.string(),
    })),
    nowMs: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    if (!isEmptyKbEnabled()) {
      return { recorded: 0, voidRevision: args.expectedVoidRevision }
    }
    await assertOrdinaryEmptyKbAccess(ctx, args.tokenIdentifier)
    if (await hasAccountDeletionTombstone(ctx, args.tokenIdentifier)) {
      return { recorded: 0, voidRevision: args.expectedVoidRevision }
    }
    if (!(await hasLearnV2Access(ctx, args.tokenIdentifier))) {
      return { recorded: 0, voidRevision: args.expectedVoidRevision }
    }
    const now = args.nowMs ?? Date.now()
    if (await hasOpenAssessmentTest(ctx, args.tokenIdentifier, now)) {
      return { recorded: 0, voidRevision: args.expectedVoidRevision }
    }
    const backfillReady = await ensurePhaseGProvenanceBackfilled(ctx)
    if (!backfillReady.ok) {
      return { recorded: 0, voidRevision: args.expectedVoidRevision }
    }
    const downstreamBackfillReady = await ensurePhaseGDownstreamLessonProvenanceBackfilled(ctx)
    if (!downstreamBackfillReady.ok) {
      return { recorded: 0, voidRevision: args.expectedVoidRevision }
    }
    const voidRow = await ctx.db.get(args.folderlessVoidId)
    if (
      !voidRow
      || voidRow.userId !== args.tokenIdentifier
      || voidRow.status !== 'active'
      || voidRow.revision !== args.expectedVoidRevision
    ) {
      return { recorded: 0, voidRevision: args.expectedVoidRevision }
    }

    const currentIntentRevision = voidRow.intentRevision ?? 1
    const existingSources = await ctx.db
      .query('phaseGFolderlessSources')
      .withIndex('by_userId_and_folderlessVoidId', q => q
        .eq('userId', args.tokenIdentifier)
        .eq('folderlessVoidId', voidRow._id))
      .take(MAX_FOLDERLESS_SOURCES_PER_VOID)

    // A13: Deduplicate strictly by opaque representation identity + contentHash (never raw query URL or host + ordinal).
    const seenDedupKeys = new Set<string>()
    const seenHashes = new Set<string>()
    for (const row of existingSources) {
      const rowIdentity = row.representationKey
        ?? row.rightsGrants?.find(g => g.key.startsWith('repr:'))?.key
        ?? await sourceRepresentationRightsKey(row.canonicalUrl ?? row.publicLocator)
      const hash = row.verifiedContentHash.trim().toLowerCase()
      if (rowIdentity && hash) seenDedupKeys.add(`${rowIdentity}|${hash}`)
      if (hash) seenHashes.add(hash)
    }

    let recorded = 0
    for (const candidate of args.candidates) {
      if (existingSources.length + recorded >= MAX_FOLDERLESS_SOURCES_PER_VOID) break
      const canonical = canonicalizeDiscoveryUrl(candidate.canonicalUrl ?? candidate.publicLocator)
      const sanitizedCanonical = canonical ? deriveCanonicalRightsUrl(canonical) : null
      const publicLoc = deriveCanonicalRightsUrl(candidate.publicLocator) ?? sanitizedCanonical
      const reprKey = canonical ? await sourceRepresentationRightsKey(canonical) : null
      const contentHash = candidate.verifiedContentHash.trim()
      const excerpt = candidate.verifiedExcerpt.trim()
      if (!canonical || !sanitizedCanonical || !publicLoc || !reprKey || !contentHash || !excerpt) continue

      const dedupKey = `${reprKey}|${contentHash.toLowerCase()}`
      if (seenDedupKeys.has(dedupKey) || seenHashes.has(contentHash.toLowerCase())) continue

      const publicSourceId = await computeOpaquePublicSourceId(canonical, contentHash)
      if (candidate.rightsStatus !== 'permitted' || !await canDeliverSource(ctx, {
        canonicalUrl: canonical,
        rightsRevision: candidate.rightsRevision,
        verifiedContentHash: contentHash,
      }, now)) continue
      const rightsKey = await sourceRightsKey(canonical) ?? undefined
      const contentKey = await sourceContentKey(contentHash)
      const storedGrants = candidate.grants?.length
        ? candidate.grants.slice(0, 12).map(({ key, revision, pathOnly }) => ({ key, revision, ...(pathOnly ? { pathOnly } : {}) }))
        : undefined
      if (storedGrants) {
        let hopWithdrawn = false
        for (const grant of storedGrants) {
          if (await isRightsGrantWithdrawn(ctx, grant, grant.pathOnly ? undefined : contentKey)) {
            hopWithdrawn = true
            break
          }
        }
        if (hopWithdrawn) continue
      }
      const displayHost = new URL(sanitizedCanonical).hostname
      await ctx.db.insert('phaseGFolderlessSources', {
        storageVersion: LEARN_PHASE_G_STORAGE_VERSION,
        userId: args.tokenIdentifier,
        folderlessVoidId: voidRow._id,
        sourceKey: publicSourceId,
        publicSourceId,
        canonicalUrl: sanitizedCanonical,
        representationKey: reprKey,
        rightsRevision: candidate.rightsRevision,
        rightsKey,
        ...(storedGrants ? { rightsGrants: storedGrants } : {}),
        ...((storedGrants && storedGrants.length > 1) || rightsKey ? { hasRedirectHops: true as const } : {}),
        intentRevision: currentIntentRevision,
        tier: 'T1',
        originalTier: 'T1',
        title: candidate.title.trim().slice(0, 300) || displayHost,
        displayHost,
        publicLocator: publicLoc,
        attribution: candidate.attribution.trim().slice(0, 240) || displayHost,
        ...(candidate.publisher?.trim() ? { publisher: candidate.publisher.trim().slice(0, 160) } : {}),
        ...(candidate.license?.trim() ? { license: candidate.license.trim().slice(0, 80) } : {}),
        ...(candidate.licenseUrl && canonicalizeDiscoveryUrl(candidate.licenseUrl) ? { licenseUrl: canonicalizeDiscoveryUrl(candidate.licenseUrl)! } : {}),
        rightsStatus: candidate.rightsStatus,
        ...(candidate.rightsProvenance ? { rightsProvenance: candidate.rightsProvenance } : {}),
        verifiedContentHash: contentHash.slice(0, 128),
        verifiedContentType: candidate.verifiedContentType,
        verifiedExcerpt: excerpt.slice(0, 2_000),
        hasEntailmentVerifiedT0Block: false,
        revision: 1,
        createdAt: now,
        updatedAt: now,
      })
      seenDedupKeys.add(dedupKey)
      seenHashes.add(contentHash.toLowerCase())
      recorded++
    }

    if (recorded > 0) {
      const ownerRow = await ctx.db
        .query('users')
        .withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', args.tokenIdentifier))
        .unique()
      if (ownerRow && ownerRow.hasPhaseGFolderlessRecords !== true) {
        await ctx.db.patch(ownerRow._id, { hasPhaseGFolderlessRecords: true })
      }
    }

    let nextVoidRevision = voidRow.revision
    if (recorded > 0 || voidRow.stage !== args.stage || voidRow.lastDiscoveryIntentRevision !== currentIntentRevision) {
      nextVoidRevision = voidRow.revision + 1
      await ctx.db.patch(voidRow._id, {
        stage: args.stage,
        lastDiscoveryIntentRevision: currentIntentRevision,
        revision: nextVoidRevision,
        updatedAt: now,
      })
    }

    return {
      recorded,
      voidRevision: nextVoidRevision,
    }
  },
})

/**
 * Loads owned folderless Void + promoted T0 source input for server-side T0
 * entailment verification, failing closed on Phase G disablement (0 DB reads),
 * account deletion, revoked entitlement, open assessment, canonical withdrawal,
 * undo/demotion away from T0, revision mismatch, or content-hash mismatch.
 */
export const getFolderlessSourceVerificationInput = internalQuery({
  args: {
    tokenIdentifier: v.string(),
    folderlessVoidId: v.id('phaseGFolderlessVoids'),
    sourceId: v.id('phaseGFolderlessSources'),
    publicSourceId: v.string(),
    expectedSourceRevision: v.number(),
    expectedContentHash: v.string(),
    nowMs: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    if (!isEmptyKbEnabled()) {
      return {
        ok: false as const,
        enabled: false as const,
        reason: 'phase_g_disabled' as const,
      }
    }
    try {
      await assertOrdinaryEmptyKbAccess(ctx, args.tokenIdentifier)
    }
    catch {
      return {
        ok: false as const,
        enabled: true as const,
        reason: 'ordinary_scope_denied' as const,
      }
    }
    if (await hasAccountDeletionTombstone(ctx, args.tokenIdentifier)) {
      return {
        ok: false as const,
        enabled: true as const,
        reason: 'account_deletion_active' as const,
      }
    }
    if (!(await hasLearnV2Access(ctx, args.tokenIdentifier))) {
      return {
        ok: false as const,
        enabled: true as const,
        reason: 'learn_v2_access_denied' as const,
      }
    }
    if (!Number.isSafeInteger(args.expectedSourceRevision) || args.expectedSourceRevision < 1) {
      return {
        ok: false as const,
        enabled: true as const,
        reason: 'invalid_revision' as const,
      }
    }
    const now = args.nowMs ?? Date.now()
    if (await hasOpenAssessmentTest(ctx, args.tokenIdentifier, now)) {
      return {
        ok: false as const,
        enabled: true as const,
        reason: 'assessment_help_denied' as const,
      }
    }

    const [voidRow, sourceRow] = await Promise.all([
      ctx.db.get(args.folderlessVoidId),
      resolveOwnedFolderlessSource(ctx, {
        tokenIdentifier: args.tokenIdentifier,
        folderlessVoidId: args.folderlessVoidId,
        sourceId: args.sourceId,
        publicSourceId: args.publicSourceId,
      }),
    ])
    if (!voidRow || voidRow.userId !== args.tokenIdentifier || voidRow.status !== 'active') {
      return {
        ok: false as const,
        enabled: true as const,
        reason: 'void_not_found' as const,
      }
    }
    if (!sourceRow) {
      return {
        ok: false as const,
        enabled: true as const,
        reason: 'source_not_found' as const,
      }
    }
    if (sourceRow.tier !== 'T0') {
      return {
        ok: false as const,
        enabled: true as const,
        reason: 'source_not_t0' as const,
      }
    }
    if (sourceRow.revision !== args.expectedSourceRevision) {
      return {
        ok: false as const,
        enabled: true as const,
        reason: 'revision_mismatch' as const,
      }
    }
    const normalizedExpectedHash = args.expectedContentHash.trim()
    const normalizedSourceHash = sourceRow.verifiedContentHash.trim()
    if (!normalizedExpectedHash || !normalizedSourceHash || normalizedSourceHash !== normalizedExpectedHash) {
      return {
        ok: false as const,
        enabled: true as const,
        reason: 'content_hash_mismatch' as const,
      }
    }
    if (await isFolderlessSourceWithdrawn(ctx, sourceRow)) {
      return {
        ok: false as const,
        enabled: true as const,
        reason: 'rights_withdrawn' as const,
      }
    }
    const excerpt = sourceRow.verifiedExcerpt.trim()
    if (!excerpt) {
      return {
        ok: false as const,
        enabled: true as const,
        reason: 'missing_verified_excerpt' as const,
      }
    }
    if (sourceRow.hasEntailmentVerifiedT0Block === true) {
      return {
        ok: false as const,
        enabled: true as const,
        reason: 'already_verified' as const,
      }
    }

    const publicSourceId = await resolvePublicSourceId(sourceRow)
    const canonicalUrl = deriveCanonicalRightsUrl(sourceRow.canonicalUrl ?? sourceRow.publicLocator) ?? sourceRow.publicLocator
    return {
      ok: true as const,
      enabled: true as const,
      folderlessVoidId: voidRow._id,
      sourceId: sourceRow._id,
      publicSourceId,
      expectedSourceRevision: sourceRow.revision,
      canonicalUrl,
      title: sourceRow.title,
      attribution: sourceRow.attribution,
      verifiedContentHash: normalizedSourceHash,
      verifiedExcerpt: excerpt,
      voidTitle: voidRow.title,
      voidFocus: voidRow.focus,
    }
  },
})

/**
 * A13: Server-side verified-block linkage for #831.
 * Transitions an accepted, non-prohibited T0 folderless source to
 * `hasEntailmentVerifiedT0Block: true` ONLY once a server-verified T0 teaching
 * block + entailment receipt hash exist (ADR-0009).
 * Short-circuits with ZERO DB reads when `HAS_PHASE_G_CAPABILITIES === false`.
 */
export const markFolderlessSourceBlockVerified = internalMutation({
  args: {
    tokenIdentifier: v.string(),
    folderlessVoidId: v.id('phaseGFolderlessVoids'),
    sourceId: v.optional(v.id('phaseGFolderlessSources')),
    publicSourceId: v.optional(v.string()),
    expectedSourceRevision: v.number(),
    expectedContentHash: v.optional(v.string()),
    verifiedTeachingBlockId: v.string(),
    entailmentReceiptHash: v.string(),
    nowMs: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    if (!isEmptyKbEnabled()) {
      return {
        enabled: false as const,
        reason: 'phase_g_disabled' as const,
        verified: false as const,
        workspace: null,
      }
    }
    await assertOrdinaryEmptyKbAccess(ctx, args.tokenIdentifier)
    if (await hasAccountDeletionTombstone(ctx, args.tokenIdentifier)) {
      throw new Error('Account deletion is in progress')
    }
    if (!(await hasLearnV2Access(ctx, args.tokenIdentifier))) {
      throw new Error('Learn V2 access denied')
    }
    assertPositiveRevision(args.expectedSourceRevision, 'Source revision')
    if (!args.sourceId && !args.publicSourceId) {
      throw new Error('Either sourceId or publicSourceId is required')
    }
    const blockId = args.verifiedTeachingBlockId.trim()
    if (!VERIFIED_BLOCK_ID_PATTERN.test(blockId)) {
      throw new Error('Invalid verified teaching block ID')
    }
    if (!SHA256_PATTERN.test(args.entailmentReceiptHash)) {
      throw new Error('Invalid entailment receipt hash')
    }
    const now = args.nowMs ?? Date.now()
    if (await hasOpenAssessmentTest(ctx, args.tokenIdentifier, now)) {
      throw new Error('Cannot verify study blocks while an assessment is open')
    }

    const [voidRow, sourceRow] = await Promise.all([
      ctx.db.get(args.folderlessVoidId),
      resolveOwnedFolderlessSource(ctx, {
        tokenIdentifier: args.tokenIdentifier,
        folderlessVoidId: args.folderlessVoidId,
        sourceId: args.sourceId,
        publicSourceId: args.publicSourceId,
      }),
    ])
    if (!voidRow || voidRow.userId !== args.tokenIdentifier || voidRow.status !== 'active') {
      throw new Error('Folderless Void not found')
    }
    if (!sourceRow) {
      throw new Error('Discovered source not found')
    }
    if (sourceRow.revision !== args.expectedSourceRevision) {
      throw new Error('Discovered source revision conflict')
    }
    if (args.expectedContentHash !== undefined) {
      const expectedHash = args.expectedContentHash.trim()
      if (!expectedHash || sourceRow.verifiedContentHash.trim() !== expectedHash) {
        throw new Error('Discovered source content hash conflict')
      }
    }
    if (sourceRow.tier !== 'T0') {
      throw new Error('Only accepted T0 sources can back an entailment-verified T0 teaching block')
    }
    if (await isFolderlessSourceWithdrawn(ctx, sourceRow) || !sourceRow.verifiedExcerpt.trim()) {
      throw new Error('Source lacks active verified evidence required for T0 block linkage')
    }

    const publicSourceId = await resolvePublicSourceId(sourceRow)
    const nextSourceRevision = sourceRow.revision + 1
    const nextVoidRevision = voidRow.revision + 1
    await ctx.db.patch(sourceRow._id, {
      publicSourceId,
      hasEntailmentVerifiedT0Block: true,
      verifiedTeachingBlockId: blockId,
      verifiedBlockAt: now,
      revision: nextSourceRevision,
      updatedAt: now,
    })
    await ctx.db.patch(voidRow._id, {
      revision: nextVoidRevision,
      updatedAt: now,
    })

    const updatedVoid = await ctx.db.get(voidRow._id)
    if (!updatedVoid) throw new Error('Folderless Void unavailable')
    const workspace = await loadWorkspace(ctx, args.tokenIdentifier, updatedVoid)
    return {
      enabled: true as const,
      verified: true as const,
      sourceId: sourceRow._id,
      publicSourceId,
      sourceRevision: nextSourceRevision,
      voidRevision: nextVoidRevision,
      verifiedTeachingBlockId: blockId,
      workspace,
    }
  },
})

export type FolderlessVoidId = Id<'phaseGFolderlessVoids'>
export type FolderlessSourceId = Id<'phaseGFolderlessSources'>
