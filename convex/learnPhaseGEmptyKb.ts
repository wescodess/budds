import { ConvexError, v } from 'convex/values'
import type { Doc, Id } from './_generated/dataModel'
import {
  internalMutation,
  mutation,
  query,
  type MutationCtx,
  type QueryCtx,
} from './lib/pilotSpaceFunctions'
import { hasLearnV2Access, requireLearnV2MutationAccess, requireLearnV2QueryAccess } from './lib/learnV2Access'
import { hasAccountDeletionTombstone } from './lib/accountDeletionTombstone'
import { hasObservedPilotAuthority } from './lib/learnV2PilotBoundary'
import { PILOT_GENERATION_OFF } from '../shared/learn-v2-pilot-space'
import {
  HAS_PHASE_G_CAPABILITIES,
  LEARN_PHASE_G_CAPABILITIES,
  LEARN_PHASE_G_PROVENANCE_POLICY_VERSION,
  LEARN_PHASE_G_STORAGE_VERSION,
} from '../shared/learn-phase-g-capabilities'
import {
  assertPromotableToT0,
  canonicalizeDiscoveryUrl,
  T2_REQUIRED_LABEL,
} from '../shared/learn-phase-g-discovery'
import { hasOpenAssessmentTest } from './learnPhaseGSearch'

const MAX_TITLE_CHARS = 200
const MAX_FOCUS_CHARS = 400
const MAX_REFLECTION_CHARS = 4_000
const MAX_CLIENT_DRAFT_KEY_CHARS = 128
const MAX_FOLDERLESS_SOURCES_PER_VOID = 12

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

function assertOrdinaryEmptyKbAccess(ctx: QueryCtx | MutationCtx, tokenIdentifier: string): void {
  if (hasObservedPilotAuthority(ctx, tokenIdentifier)) {
    throw new ConvexError({ code: PILOT_GENERATION_OFF })
  }
}

function projectFolderlessWorkspace(
  voidRow: Doc<'phaseGFolderlessVoids'>,
  sources: Doc<'phaseGFolderlessSources'>[],
) {
  const sortedSources = [...sources].sort((a, b) => {
    if (a.tier !== b.tier) return a.tier === 'T0' ? -1 : 1
    return a.createdAt - b.createdAt
  })

  const authoritativeT0SourceIds = sortedSources
    .filter(source => source.tier === 'T0')
    .map(source => source._id)
  const candidateT1Count = sortedSources.filter(source => source.tier === 'T1').length
  const hasEntailmentVerifiedT0Block = sortedSources.some(
    source => source.tier === 'T0' && source.hasEntailmentVerifiedT0Block === true,
  )
  // ADR-0009: mastery measurement strictly requires at least one server-verified
  // accepted T0 source backing an entailment-verified T0 teaching block.
  const masteryMeasurementAllowed = authoritativeT0SourceIds.length > 0 && hasEntailmentVerifiedT0Block

  return {
    voidId: voidRow._id,
    revision: voidRow.revision,
    stage: voidRow.stage,
    status: voidRow.status,
    intent: {
      title: voidRow.title,
      familiarity: voidRow.familiarity,
      focus: voidRow.focus,
    },
    exploratoryReflection: voidRow.exploratoryReflection ?? '',
    reflectionUpdatedAt: voidRow.reflectionUpdatedAt ?? null,
    sources: sortedSources.map(source => ({
      id: source._id,
      sourceKey: source.sourceKey,
      tier: source.tier,
      originalTier: source.originalTier,
      canUndo: source.tier === 'T0' && source.originalTier === 'T1',
      title: source.title,
      displayHost: source.displayHost,
      publicLocator: source.publicLocator,
      attribution: source.attribution,
      ...(source.publisher ? { publisher: source.publisher } : {}),
      ...(source.license ? { license: source.license } : {}),
      ...(source.licenseUrl ? { licenseUrl: source.licenseUrl } : {}),
      rightsStatus: source.rightsStatus,
      ...(source.rightsProvenance ? { rightsProvenance: source.rightsProvenance } : {}),
      verifiedContentType: source.verifiedContentType,
      verifiedExcerpt: source.verifiedExcerpt,
      hasEntailmentVerifiedT0Block: source.hasEntailmentVerifiedT0Block,
      promotedAt: source.promotedAt ?? null,
      revision: source.revision,
    })),
    provenance: {
      policyVersion: LEARN_PHASE_G_PROVENANCE_POLICY_VERSION,
      acceptedT0Count: authoritativeT0SourceIds.length,
      candidateT1Count,
      authoritativeT0SourceIds,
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
) {
  const sources = await ctx.db
    .query('phaseGFolderlessSources')
    .withIndex('by_userId_and_folderlessVoidId', q => q
      .eq('userId', tokenIdentifier)
      .eq('folderlessVoidId', voidRow._id))
    .take(MAX_FOLDERLESS_SOURCES_PER_VOID)
  return projectFolderlessWorkspace(voidRow, sources)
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
    assertOrdinaryEmptyKbAccess(ctx, tokenIdentifier)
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
      status: 'active',
      revision: 1,
      createdAt: now,
      updatedAt: now,
    })
    const ownerRow = await ctx.db
      .query('users')
      .withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', tokenIdentifier))
      .unique()
    if (ownerRow && ownerRow.hasPhaseGSearchRecords !== true) {
      await ctx.db.patch(ownerRow._id, { hasPhaseGSearchRecords: true })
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
    assertOrdinaryEmptyKbAccess(ctx, tokenIdentifier)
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
    await ctx.db.patch(existing._id, {
      title,
      familiarity: args.familiarity,
      focus,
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
    assertOrdinaryEmptyKbAccess(ctx, tokenIdentifier)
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

    const workspace = await loadWorkspace(ctx, tokenIdentifier, voidRow)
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
    sourceId: v.id('phaseGFolderlessSources'),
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
    assertOrdinaryEmptyKbAccess(ctx, tokenIdentifier)
    if (await hasAccountDeletionTombstone(ctx, tokenIdentifier)) {
      throw new Error('Account deletion is in progress')
    }
    assertPositiveRevision(args.expectedSourceRevision, 'Source revision')

    if (args.declaredTier !== undefined) {
      assertPromotableToT0(args.declaredTier)
    }

    const now = Date.now()
    if (await hasOpenAssessmentTest(ctx, tokenIdentifier, now)) {
      throw new Error('Cannot accept new study sources while an assessment is open')
    }

    const [voidRow, sourceRow] = await Promise.all([
      ctx.db.get(args.folderlessVoidId),
      ctx.db.get(args.sourceId),
    ])
    if (!voidRow || voidRow.userId !== tokenIdentifier || voidRow.status !== 'active') {
      throw new Error('Folderless Void not found')
    }
    if (!sourceRow || sourceRow.userId !== tokenIdentifier || sourceRow.folderlessVoidId !== voidRow._id) {
      throw new Error('Discovered source not found')
    }
    if (sourceRow.revision !== args.expectedSourceRevision) {
      throw new Error('Discovered source revision conflict')
    }

    assertPromotableToT0(sourceRow.tier)
    if (!sourceRow.verifiedContentHash.trim() || !sourceRow.verifiedExcerpt.trim()) {
      throw new Error('Source lacks verified publisher evidence required for T0 promotion')
    }

    const nextSourceRevision = sourceRow.revision + 1
    const nextVoidRevision = voidRow.revision + 1
    await ctx.db.patch(sourceRow._id, {
      tier: 'T0',
      promotedAt: now,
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
      promoted: true as const,
      sourceId: sourceRow._id,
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
    sourceId: v.id('phaseGFolderlessSources'),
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
    assertOrdinaryEmptyKbAccess(ctx, tokenIdentifier)
    if (await hasAccountDeletionTombstone(ctx, tokenIdentifier)) {
      throw new Error('Account deletion is in progress')
    }
    assertPositiveRevision(args.expectedSourceRevision, 'Source revision')

    const [voidRow, sourceRow] = await Promise.all([
      ctx.db.get(args.folderlessVoidId),
      ctx.db.get(args.sourceId),
    ])
    if (!voidRow || voidRow.userId !== tokenIdentifier || voidRow.status !== 'active') {
      throw new Error('Folderless Void not found')
    }
    if (!sourceRow || sourceRow.userId !== tokenIdentifier || sourceRow.folderlessVoidId !== voidRow._id) {
      throw new Error('Discovered source not found')
    }
    if (sourceRow.revision !== args.expectedSourceRevision) {
      throw new Error('Discovered source revision conflict')
    }
    if (sourceRow.tier !== 'T0' || sourceRow.originalTier !== 'T1') {
      throw new Error('Only promoted T1 sources can undo T0 acceptance')
    }

    const now = Date.now()
    const nextSourceRevision = sourceRow.revision + 1
    const nextVoidRevision = voidRow.revision + 1
    await ctx.db.patch(sourceRow._id, {
      tier: 'T1',
      promotedAt: undefined,
      hasEntailmentVerifiedT0Block: false,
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
    assertOrdinaryEmptyKbAccess(ctx, tokenIdentifier)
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
 * Internal persistence hook called by `orchestratePhaseGDiscovery` after atomic
 * delivery authority succeeds for a `folderless_first_lesson` scope. Persists
 * verified T1 publisher candidates into `phaseGFolderlessSources` so #831 UI
 * can read, inspect, and promote them across reloads.
 */
export const recordFolderlessDiscoveredCandidates = internalMutation({
  args: {
    tokenIdentifier: v.string(),
    folderlessVoidId: v.id('phaseGFolderlessVoids'),
    expectedVoidRevision: v.number(),
    stage: folderlessStageValidator,
    candidates: v.array(v.object({
      sourceKey: v.string(),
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
    if (await hasAccountDeletionTombstone(ctx, args.tokenIdentifier)) {
      return { recorded: 0, voidRevision: args.expectedVoidRevision }
    }
    if (!(await hasLearnV2Access(ctx, args.tokenIdentifier))) {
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

    const existingSources = await ctx.db
      .query('phaseGFolderlessSources')
      .withIndex('by_userId_and_folderlessVoidId', q => q
        .eq('userId', args.tokenIdentifier)
        .eq('folderlessVoidId', voidRow._id))
      .take(MAX_FOLDERLESS_SOURCES_PER_VOID)

    const seenKeys = new Set(existingSources.map(row => row.sourceKey))
    const seenHashes = new Set(existingSources.map(row => row.verifiedContentHash.toLowerCase()))
    const now = args.nowMs ?? Date.now()
    let recorded = 0

    for (const candidate of args.candidates) {
      if (existingSources.length + recorded >= MAX_FOLDERLESS_SOURCES_PER_VOID) break
      const canonical = canonicalizeDiscoveryUrl(candidate.publicLocator)
      const contentHash = candidate.verifiedContentHash.trim()
      const excerpt = candidate.verifiedExcerpt.trim()
      if (!canonical || !contentHash || !excerpt) continue
      if (seenKeys.has(candidate.sourceKey) || seenHashes.has(contentHash.toLowerCase())) continue

      const displayHost = new URL(canonical).hostname
      await ctx.db.insert('phaseGFolderlessSources', {
        storageVersion: LEARN_PHASE_G_STORAGE_VERSION,
        userId: args.tokenIdentifier,
        folderlessVoidId: voidRow._id,
        sourceKey: candidate.sourceKey.slice(0, 128),
        tier: 'T1',
        originalTier: 'T1',
        title: candidate.title.trim().slice(0, 300) || displayHost,
        displayHost,
        publicLocator: canonical,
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
      seenKeys.add(candidate.sourceKey)
      seenHashes.add(contentHash.toLowerCase())
      recorded++
    }

    let nextVoidRevision = voidRow.revision
    if (recorded > 0 || voidRow.stage !== args.stage) {
      nextVoidRevision = voidRow.revision + 1
      await ctx.db.patch(voidRow._id, {
        stage: args.stage,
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

export type FolderlessVoidId = Id<'phaseGFolderlessVoids'>
export type FolderlessSourceId = Id<'phaseGFolderlessSources'>
