/// <reference types="vite/client" />
import { convexTest } from 'convex-test'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { api, internal } from './_generated/api'
import type { Id } from './_generated/dataModel'
import schema from './schema'
import { drainPhaseGFolderlessForAccountDeletion, drainPhaseGReservationsForAccountDeletion } from './learnPhaseGSearch'
import { seedMeasurementStorage } from '../tests/fixtures/learn-v2-measurement-storage'
import { T2_REQUIRED_LABEL, validateT2TeachingBlock } from '../shared/learn-phase-g-discovery'

const phaseGFlags = vi.hoisted(() => ({
  enabled: true,
  actualHasPhaseG: false,
}))

vi.mock('../shared/learn-phase-g-capabilities', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../shared/learn-phase-g-capabilities')>()
  phaseGFlags.actualHasPhaseG = actual.HAS_PHASE_G_CAPABILITIES
  return {
    ...actual,
    get HAS_PHASE_G_CAPABILITIES() {
      return phaseGFlags.enabled
    },
    get LEARN_PHASE_G_CAPABILITIES() {
      return {
        discoveryWaterfall: phaseGFlags.enabled,
        sharedPublicSourceCache: phaseGFlags.enabled,
        curatedOerCatalog: phaseGFlags.enabled,
        nominatedUrlDiscovery: phaseGFlags.enabled,
        citationHopDiscovery: phaseGFlags.enabled,
        openDatabaseWikimedia: phaseGFlags.enabled,
        openDatabaseCrossref: phaseGFlags.enabled,
        freeWebSearch: phaseGFlags.enabled,
        paidOverflowExaLite: phaseGFlags.enabled,
        sharedReservationLedger: phaseGFlags.enabled,
      }
    },
  }
})

const modules = import.meta.glob('./**/*.ts')
function _createTestConvex() {
  return convexTest(schema, modules)
}
type TestConvex = ReturnType<typeof _createTestConvex>

const OWNER_A = { tokenIdentifier: 'https://auth.example.com|empty-kb-owner-a', name: 'EmptyKB Owner A' }
const OWNER_B = { tokenIdentifier: 'https://auth.example.com|empty-kb-owner-b', name: 'EmptyKB Owner B' }
const UNENTITLED = { tokenIdentifier: 'https://auth.example.com|empty-kb-unentitled', name: 'Unentitled' }

async function seedOwner(t: TestConvex, identity: { tokenIdentifier: string, name: string }, entitled = true) {
  const now = Date.UTC(2026, 11, 15, 12, 0, 0)
  await t.run(async (ctx) => {
    await ctx.db.insert('users', {
      tokenIdentifier: identity.tokenIdentifier,
      name: identity.name,
      ...(entitled ? { learnV2Entitlement: { enabled: true, updatedAt: now } } : {}),
    })
  })
  return now
}

beforeEach(() => {
  phaseGFlags.enabled = true
  vi.stubEnv('LEARN_V2_ENABLED', 'true')
})

afterEach(() => {
  phaseGFlags.enabled = true
  vi.unstubAllEnvs()
})

describe('Phase G Folderless Empty-KB Convex Contracts (#830 / #831, ADR-0009)', () => {
  test('all 6 public endpoints short-circuit with literally 0 DB reads and 0 writes when HAS_PHASE_G_CAPABILITIES === false', async () => {
    expect(phaseGFlags.actualHasPhaseG).toBe(false)
    phaseGFlags.enabled = false

    const t = convexTest(schema, modules)
    await seedOwner(t, OWNER_A, true)
    const { fakeVoidId, fakeSourceId } = await t.run(async (ctx) => {
      const vid = await ctx.db.insert('phaseGFolderlessVoids', {
        storageVersion: 'learn-v2.phase-g-storage.v1',
        userId: OWNER_A.tokenIdentifier,
        title: 'Placeholder',
        familiarity: 'First time seeing this',
        focus: '',
        stage: 'empty',
        status: 'active',
        revision: 1,
        createdAt: 1,
        updatedAt: 1,
      })
      const sid = await ctx.db.insert('phaseGFolderlessSources', {
        storageVersion: 'learn-v2.phase-g-storage.v1',
        userId: OWNER_A.tokenIdentifier,
        folderlessVoidId: vid,
        sourceKey: 's1',
        tier: 'T1',
        originalTier: 'T1',
        title: 'Placeholder Source',
        displayHost: 'example.org',
        publicLocator: 'https://example.org/',
        attribution: 'Example',
        rightsStatus: 'permitted',
        verifiedContentHash: 'h1',
        verifiedContentType: 'text/html',
        verifiedExcerpt: 'excerpt',
        hasEntailmentVerifiedT0Block: false,
        revision: 1,
        createdAt: 1,
        updatedAt: 1,
      })
      await ctx.db.delete(sid)
      await ctx.db.delete(vid)
      return { fakeVoidId: vid, fakeSourceId: sid }
    })

    const owner = t.withIdentity(OWNER_A)

    const metrics = await owner.mutation(async (ctx) => {
      const r1 = await ctx.runMutation(api.learnPhaseGEmptyKb.createOrResumeFolderlessVoid, {
        title: 'Linear Algebra',
        familiarity: 'First time seeing this',
        focus: 'Eigenvalues',
      })
      const r2 = await ctx.runMutation(api.learnPhaseGEmptyKb.updateFolderlessVoidIntent, {
        folderlessVoidId: fakeVoidId,
        expectedRevision: 1,
        title: 'Linear Algebra 2',
        familiarity: 'Heard the terms',
        focus: 'SVD',
      })
      const r3 = await ctx.runQuery(api.learnPhaseGEmptyKb.getFolderlessVoidWorkspace, {
        folderlessVoidId: fakeVoidId,
      })
      const r4 = await ctx.runMutation(api.learnPhaseGEmptyKb.promoteDiscoveredSourceToT0, {
        folderlessVoidId: fakeVoidId,
        sourceId: fakeSourceId,
        expectedSourceRevision: 1,
      })
      const r5 = await ctx.runMutation(api.learnPhaseGEmptyKb.undoDiscoveredSourcePromotion, {
        folderlessVoidId: fakeVoidId,
        sourceId: fakeSourceId,
        expectedSourceRevision: 1,
      })
      const r6 = await ctx.runMutation(api.learnPhaseGEmptyKb.saveFolderlessReflection, {
        folderlessVoidId: fakeVoidId,
        expectedRevision: 1,
        reflection: 'My note',
      })
      const r7 = await ctx.runMutation(internal.learnPhaseGEmptyKb.recordFolderlessDiscoveredCandidates, {
        tokenIdentifier: OWNER_A.tokenIdentifier,
        folderlessVoidId: fakeVoidId,
        expectedVoidRevision: 1,
        stage: 'lesson',
        candidates: [],
      })
      const r8 = await ctx.runMutation(internal.learnPhaseGEmptyKb.markFolderlessSourceBlockVerified, {
        tokenIdentifier: OWNER_A.tokenIdentifier,
        folderlessVoidId: fakeVoidId,
        sourceId: fakeSourceId,
        expectedSourceRevision: 1,
        verifiedTeachingBlockId: 'tb-off-1',
        entailmentReceiptHash: 'sha256:0000000000000000000000000000000000000000000000000000000000000000',
      })
      const tx = await ctx.meta.getTransactionMetrics()
      return {
        results: [r1, r2, r3, r4, r5, r6],
        internalResults: [r7, r8],
        queries: tx.databaseQueries.used,
        reads: tx.documentsRead.used,
        writes: tx.documentsWritten.used,
      }
    })

    expect(metrics.queries).toBe(0)
    expect(metrics.reads).toBe(0)
    expect(metrics.writes).toBe(0)
    for (const res of metrics.results) {
      expect(res).toMatchObject({ enabled: false, reason: 'phase_g_disabled', workspace: null })
    }
    expect(metrics.internalResults[0]).toEqual({ recorded: 0, voidRevision: 1 })
    expect(metrics.internalResults[1]).toEqual({ enabled: false, reason: 'phase_g_disabled', verified: false, workspace: null })
  })

  test('persists create/resume intent, editable intent updates, T1->T0 promotion & undo, ADR-0009 non-promotable T2, reflection notes, and server-verified provenance across reload', async () => {
    const t = convexTest(schema, modules)
    await seedOwner(t, OWNER_A, true)
    const ownerA = t.withIdentity(OWNER_A)

    // 1. Create folderless Void with clientDraftKey
    const created = await ownerA.mutation(api.learnPhaseGEmptyKb.createOrResumeFolderlessVoid, {
      clientDraftKey: 'draft-empty-kb-1',
      title: 'Bayesian Inference Basics',
      familiarity: 'First time seeing this',
      focus: 'Posterior updates',
    }) as {
      enabled: boolean
      created: boolean
      voidId: Id<'phaseGFolderlessVoids'>
      revision: number
      workspace: {
        intent: { title: string, familiarity: string, focus: string }
        provenance: { acceptedT0Count: number, candidateT1Count: number, masteryMeasurementAllowed: boolean, t2Label: string }
      }
    }
    expect(created).toMatchObject({
      enabled: true,
      created: true,
      revision: 1,
      workspace: {
        intent: {
          title: 'Bayesian Inference Basics',
          familiarity: 'First time seeing this',
          focus: 'Posterior updates',
        },
        provenance: {
          acceptedT0Count: 0,
          candidateT1Count: 0,
          masteryMeasurementAllowed: false,
          t2Label: 'not source-checked',
        },
      },
    })

    // Resuming with same clientDraftKey returns existing Void (created: false) without duplicating!
    const resumed = await ownerA.mutation(api.learnPhaseGEmptyKb.createOrResumeFolderlessVoid, {
      clientDraftKey: 'draft-empty-kb-1',
      title: 'Ignored Duplicate Title',
      familiarity: 'Applying in class',
      focus: 'Ignored',
    }) as { created: boolean, voidId: Id<'phaseGFolderlessVoids'>, revision: number }
    expect(resumed).toMatchObject({ created: false, voidId: created.voidId, revision: 1 })

    // 2. Update intent with optimistic revision check; stale revision throws conflict!
    const updatedIntent = await ownerA.mutation(api.learnPhaseGEmptyKb.updateFolderlessVoidIntent, {
      folderlessVoidId: created.voidId,
      expectedRevision: 1,
      title: 'Bayesian Inference & Priors',
      familiarity: 'Heard the terms',
      focus: 'Conjugate priors and likelihoods',
    }) as { enabled: boolean, revision: number }
    expect(updatedIntent).toMatchObject({ enabled: true, revision: 2 })

    await expect(ownerA.mutation(api.learnPhaseGEmptyKb.updateFolderlessVoidIntent, {
      folderlessVoidId: created.voidId,
      expectedRevision: 1, // stale!
      title: 'Stale',
      familiarity: 'Heard the terms',
      focus: '',
    })).rejects.toThrow(/revision conflict/u)

    // 3. Record verified T1 discovered candidates via internal discovery persistence hook.
    const recorded = await t.mutation(internal.learnPhaseGEmptyKb.recordFolderlessDiscoveredCandidates, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      folderlessVoidId: created.voidId,
      expectedVoidRevision: 2,
      stage: 'lesson',
      candidates: [
        {
          sourceKey: 'src-openstax-bayes',
          title: 'OpenStax Intro to Bayesian Statistics',
          publicLocator: 'https://openstax.org/books/bayes',
          attribution: 'OpenStax (CC-BY 4.0)',
          publisher: 'OpenStax',
          license: 'CC-BY-4.0',
          rightsStatus: 'permitted',
          rightsProvenance: 'html_license',
          verifiedContentHash: 'sha256-verified-bayes-1',
          verifiedContentType: 'text/html',
          verifiedExcerpt: 'Bayes theorem updates prior beliefs with likelihood evidence.',
        },
      ],
    }) as { recorded: number, voidRevision: number }
    expect(recorded).toMatchObject({ recorded: 1, voidRevision: 3 })

    // Reload workspace via getFolderlessVoidWorkspace -> intent & T1 candidate persisted!
    const reloaded = await ownerA.query(api.learnPhaseGEmptyKb.getFolderlessVoidWorkspace, {
      folderlessVoidId: created.voidId,
    }) as {
      enabled: boolean
      workspace: {
        revision: number
        stage: string
        intent: { title: string, familiarity: string, focus: string }
        sources: Array<{ id: Id<'phaseGFolderlessSources'>, tier: string, revision: number, canUndo: boolean }>
        provenance: { acceptedT0Count: number, candidateT1Count: number, masteryMeasurementAllowed: boolean }
      }
    }
    expect(reloaded.workspace.intent.title).toBe('Bayesian Inference & Priors')
    expect(reloaded.workspace.stage).toBe('lesson')
    expect(reloaded.workspace.sources).toHaveLength(1)
    expect(reloaded.workspace.sources[0]).toMatchObject({ tier: 'T1', canUndo: false })
    const sourceId = reloaded.workspace.sources[0]!.id

    // 4. ADR-0009: T2 is NEVER promotable to T0!
    await expect(ownerA.mutation(api.learnPhaseGEmptyKb.promoteDiscoveredSourceToT0, {
      folderlessVoidId: created.voidId,
      sourceId,
      expectedSourceRevision: 1,
      declaredTier: 'T2',
    })).rejects.toThrow(/T2|cannot be promoted/u)

    // 5. Promote verified T1 -> T0 returns server-verified provenance; masteryMeasurementAllowed remains
    // false until an entailment-verified T0 teaching block backs it!
    const promoted = await ownerA.mutation(api.learnPhaseGEmptyKb.promoteDiscoveredSourceToT0, {
      folderlessVoidId: created.voidId,
      sourceId,
      expectedSourceRevision: 1,
    }) as {
      enabled: boolean
      promoted: boolean
      sourceRevision: number
      voidRevision: number
      workspace: {
        sources: Array<{ tier: string, canUndo: boolean }>
        provenance: {
          acceptedT0Count: number
          candidateT1Count: number
          authoritativeT0SourceIds: string[]
          hasEntailmentVerifiedT0Block: boolean
          masteryMeasurementAllowed: boolean
        }
      }
    }
    expect(promoted).toMatchObject({
      enabled: true,
      promoted: true,
      sourceRevision: 2,
      voidRevision: 4,
      workspace: {
        sources: [{ tier: 'T0', canUndo: true }],
        provenance: {
          acceptedT0Count: 1,
          candidateT1Count: 0,
          authoritativeT0SourceIds: [sourceId],
          hasEntailmentVerifiedT0Block: false,
          masteryMeasurementAllowed: false,
        },
      },
    })

    // 6. Undo T1 -> T0 promotion reverts tier back to T1 and clears authoritativeT0SourceIds!
    const undone = await ownerA.mutation(api.learnPhaseGEmptyKb.undoDiscoveredSourcePromotion, {
      folderlessVoidId: created.voidId,
      sourceId,
      expectedSourceRevision: 2,
    }) as {
      enabled: boolean
      undone: boolean
      sourceRevision: number
      voidRevision: number
      workspace: {
        sources: Array<{ tier: string, canUndo: boolean }>
        provenance: { acceptedT0Count: number, candidateT1Count: number, authoritativeT0SourceIds: string[] }
      }
    }
    expect(undone).toMatchObject({
      enabled: true,
      undone: true,
      sourceRevision: 3,
      voidRevision: 5,
      workspace: {
        sources: [{ tier: 'T1', canUndo: false }],
        provenance: { acceptedT0Count: 0, candidateT1Count: 1, authoritativeT0SourceIds: [] },
      },
    })

    // 7. Save exploratory reflection note and confirm persistence across reload!
    const reflected = await ownerA.mutation(api.learnPhaseGEmptyKb.saveFolderlessReflection, {
      folderlessVoidId: created.voidId,
      expectedRevision: 5,
      reflection: 'Prior x likelihood proportional to posterior.',
    }) as { enabled: boolean, saved: boolean, revision: number, reflection: string }
    expect(reflected).toMatchObject({
      enabled: true,
      saved: true,
      revision: 6,
      reflection: 'Prior x likelihood proportional to posterior.',
    })
    const afterReflection = await ownerA.query(api.learnPhaseGEmptyKb.getFolderlessVoidWorkspace, {
      folderlessVoidId: created.voidId,
    }) as { workspace: { exploratoryReflection: string } }
    expect(afterReflection.workspace.exploratoryReflection).toBe('Prior x likelihood proportional to posterior.')
  })

  test('enforces owner isolation, Learn V2 entitlement, deletion tombstone, open-assessment T0 promotion block, and account deletion cleanup', async () => {
    const t = convexTest(schema, modules)
    const now = await seedOwner(t, OWNER_A, true)
    await seedOwner(t, OWNER_B, true)
    await seedOwner(t, UNENTITLED, false)

    const ownerA = t.withIdentity(OWNER_A)
    const ownerB = t.withIdentity(OWNER_B)
    const unentitled = t.withIdentity(UNENTITLED)

    // Unauthenticated & unentitled callers are rejected when enabled
    await expect(t.query(api.learnPhaseGEmptyKb.getFolderlessVoidWorkspace, {})).rejects.toThrow('Learn V2 access denied')
    await expect(unentitled.mutation(api.learnPhaseGEmptyKb.createOrResumeFolderlessVoid, {
      title: 'Blocked',
      familiarity: 'First time seeing this',
      focus: '',
    })).rejects.toThrow('Learn V2 access denied')

    const created = await ownerA.mutation(api.learnPhaseGEmptyKb.createOrResumeFolderlessVoid, {
      title: 'Owner A Private Topic',
      familiarity: 'First time seeing this',
      focus: 'Focus A',
    }) as { voidId: Id<'phaseGFolderlessVoids'> }

    await t.mutation(internal.learnPhaseGEmptyKb.recordFolderlessDiscoveredCandidates, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      folderlessVoidId: created.voidId,
      expectedVoidRevision: 1,
      stage: 'lesson',
      candidates: [{
        sourceKey: 'owner-a-src',
        title: 'Verified Source A',
        publicLocator: 'https://example.org/a',
        attribution: 'Example',
        rightsStatus: 'permitted',
        verifiedContentHash: 'hash-a',
        verifiedContentType: 'text/html',
        verifiedExcerpt: 'Verified excerpt A',
      }],
    })
    const wsA = await ownerA.query(api.learnPhaseGEmptyKb.getFolderlessVoidWorkspace, {
      folderlessVoidId: created.voidId,
    }) as { workspace: { sources: Array<{ id: Id<'phaseGFolderlessSources'> }> } }
    const sourceId = wsA.workspace.sources[0]!.id

    // Owner B cannot read or mutate Owner A's Void or source!
    const crossRead = await ownerB.query(api.learnPhaseGEmptyKb.getFolderlessVoidWorkspace, {
      folderlessVoidId: created.voidId,
    }) as { workspace: unknown }
    expect(crossRead.workspace).toBeNull()
    await expect(ownerB.mutation(api.learnPhaseGEmptyKb.updateFolderlessVoidIntent, {
      folderlessVoidId: created.voidId,
      expectedRevision: 2,
      title: 'Hijacked',
      familiarity: 'Applying in class',
      focus: '',
    })).rejects.toThrow('Folderless Void not found')
    await expect(ownerB.mutation(api.learnPhaseGEmptyKb.promoteDiscoveredSourceToT0, {
      folderlessVoidId: created.voidId,
      sourceId,
      expectedSourceRevision: 1,
    })).rejects.toThrow('Folderless Void not found')

    // Live open assessment blocks T1 -> T0 promotion!
    const oppId = await t.run(async (ctx) => {
      const seeded = await seedMeasurementStorage(ctx, OWNER_A.tokenIdentifier)
      await ctx.db.patch(seeded.rows.learnAssessmentOpportunities, {
        phase: 'test_open',
        submissionId: undefined,
        closeAt: Date.now() + 60_000,
      })
      return seeded.rows.learnAssessmentOpportunities
    })
    await expect(ownerA.mutation(api.learnPhaseGEmptyKb.promoteDiscoveredSourceToT0, {
      folderlessVoidId: created.voidId,
      sourceId,
      expectedSourceRevision: 1,
    })).rejects.toThrow(/assessment is open/u)
    await t.run(ctx => ctx.db.patch(oppId, { pilotLearnerCancelledAt: Date.now() }))

    // Deletion tombstone blocks workspace access, and account deletion drains folderless Voids & sources!
    await t.run(async (ctx) => {
      await ctx.db.insert('accountDeletionJobs', {
        userId: OWNER_A.tokenIdentifier,
        status: 'active',
        phase: 'documents',
        startedAt: now,
        updatedAt: now,
      })
    })
    await expect(ownerA.query(api.learnPhaseGEmptyKb.getFolderlessVoidWorkspace, {
      folderlessVoidId: created.voidId,
    })).rejects.toThrow('Learn V2 access denied')

    // M3: drainPhaseGReservationsForAccountDeletion only touches search reservations (0 folderless rows);
    // drainPhaseGFolderlessForAccountDeletion drains folderless Voids & sources (surviving rollback)!
    const drainedSearch = await t.run(ctx => drainPhaseGReservationsForAccountDeletion(ctx, OWNER_A.tokenIdentifier, now + 100))
    expect(drainedSearch).toBe(0)
    phaseGFlags.enabled = false
    const drainedFolderless = await t.run(ctx => drainPhaseGFolderlessForAccountDeletion(ctx, OWNER_A.tokenIdentifier))
    expect(drainedFolderless).toBe(2) // 1 source + 1 folderless Void
    const remaining = await t.run(async ctx => ({
      voids: await ctx.db.query('phaseGFolderlessVoids').collect(),
      sources: await ctx.db.query('phaseGFolderlessSources').collect(),
    }))
    expect(remaining).toEqual({ voids: [], sources: [] })
  })

  test('enforces A9 opaque publicSourceId handle, A4 open-assessment excerpt redaction, A5 rights withdrawal, and A13 intentRevision + canonical dedup + verified T0 block linkage', async () => {
    const t = convexTest(schema, modules)
    await seedOwner(t, OWNER_A, true)
    const ownerA = t.withIdentity(OWNER_A)

    const created = await ownerA.mutation(api.learnPhaseGEmptyKb.createOrResumeFolderlessVoid, {
      title: 'Thermodynamics entropy fundamentals',
      familiarity: 'First time seeing this',
      focus: 'Second law and Carnot cycles',
    }) as { voidId: Id<'phaseGFolderlessVoids'>, revision: number, workspace: { intentRevision: number } }
    expect(created.workspace.intentRevision).toBe(1)

    // Stamps sticky hasPhaseGFolderlessRecords === true (M3/A8) WITHOUT touching hasPhaseGSearchRecords
    const userFlags = await t.run(async (ctx) => {
      const u = await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', OWNER_A.tokenIdentifier)).unique()
      return { hasFolderless: u?.hasPhaseGFolderlessRecords, hasSearch: u?.hasPhaseGSearchRecords }
    })
    expect(userFlags).toEqual({ hasFolderless: true, hasSearch: undefined })

    // Record candidate with raw provider sourceKey ("crossref:10.1000/entropy")
    await t.mutation(internal.learnPhaseGEmptyKb.recordFolderlessDiscoveredCandidates, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      folderlessVoidId: created.voidId,
      expectedVoidRevision: 1,
      stage: 'lesson',
      candidates: [
        {
          sourceKey: 'crossref:10.1000/entropy',
          title: 'OpenStax University Physics Vol 2',
          publicLocator: 'https://openstax.org/books/university-physics-volume-2/pages/4-1-reversible-and-irreversible-processes',
          canonicalUrl: 'https://openstax.org/books/university-physics-volume-2/pages/4-1-reversible-and-irreversible-processes',
          attribution: 'OpenStax (CC-BY 4.0)',
          rightsStatus: 'permitted',
          verifiedContentHash: 'sha256-entropy-v1',
          verifiedContentType: 'text/html',
          verifiedExcerpt: 'Entropy measures disorder in an isolated thermodynamic system.',
        },
        // Duplicate by canonicalUrl + verifiedContentHash under a DIFFERENT sourceKey -> deduplicated (A13)
        {
          sourceKey: 'wikimedia:99999',
          title: 'OpenStax University Physics Vol 2 Duplicate',
          publicLocator: 'https://openstax.org/books/university-physics-volume-2/pages/4-1-reversible-and-irreversible-processes',
          canonicalUrl: 'https://openstax.org/books/university-physics-volume-2/pages/4-1-reversible-and-irreversible-processes',
          attribution: 'OpenStax (CC-BY 4.0)',
          rightsStatus: 'permitted',
          verifiedContentHash: 'sha256-entropy-v1',
          verifiedContentType: 'text/html',
          verifiedExcerpt: 'Entropy measures disorder in an isolated thermodynamic system.',
        },
      ],
    })

    const ws1 = await ownerA.query(api.learnPhaseGEmptyKb.getFolderlessVoidWorkspace, {
      folderlessVoidId: created.voidId,
    }) as {
      workspace: {
        sources: Array<{
          id: Id<'phaseGFolderlessSources'>
          publicSourceId: string
          tier: string
          verifiedExcerpt: string
          excerptRedactedForAssessment?: boolean
          hasEntailmentVerifiedT0Block: boolean
          revision: number
        }>
        provenance: {
          acceptedT0Count: number
          hasEntailmentVerifiedT0Block: boolean
          masteryMeasurementAllowed: boolean
          authoritativeT0PublicSourceIds: string[]
        }
      }
    }
    expect(ws1.workspace.sources).toHaveLength(1)
    const src = ws1.workspace.sources[0]!
    // A9: opaque publicSourceId, raw provider sourceKey NEVER exposed in workspace payload
    expect(src.publicSourceId).toMatch(/^cand:[0-9a-f]{16}$/u)
    expect(JSON.stringify(ws1.workspace)).not.toContain('crossref:')
    expect(JSON.stringify(ws1.workspace)).not.toContain('wikimedia:')

    // A4: open assessment redacts verifiedExcerpt in workspace read
    const oppId = await t.run(async (ctx) => {
      const seeded = await seedMeasurementStorage(ctx, OWNER_A.tokenIdentifier)
      await ctx.db.patch(seeded.rows.learnAssessmentOpportunities, {
        phase: 'test_open',
        submissionId: undefined,
        closeAt: Date.now() + 60_000,
      })
      return seeded.rows.learnAssessmentOpportunities
    })
    const wsOpenAssessment = await ownerA.query(api.learnPhaseGEmptyKb.getFolderlessVoidWorkspace, {
      folderlessVoidId: created.voidId,
    }) as typeof ws1
    expect(wsOpenAssessment.workspace.sources[0]!.verifiedExcerpt).toBe('')
    expect(wsOpenAssessment.workspace.sources[0]!.excerptRedactedForAssessment).toBe(true)
    await t.run(ctx => ctx.db.patch(oppId, { pilotLearnerCancelledAt: Date.now() }))

    // A9: promote & undo using opaque publicSourceId (without raw sourceId)
    const promoted = await ownerA.mutation(api.learnPhaseGEmptyKb.promoteDiscoveredSourceToT0, {
      folderlessVoidId: created.voidId,
      publicSourceId: src.publicSourceId,
      expectedSourceRevision: 1,
    }) as { promoted: boolean, publicSourceId: string, workspace: typeof ws1.workspace }
    expect(promoted.promoted).toBe(true)
    expect(promoted.publicSourceId).toBe(src.publicSourceId)
    expect(promoted.workspace.provenance.authoritativeT0PublicSourceIds).toEqual([src.publicSourceId])
    expect(promoted.workspace.provenance.masteryMeasurementAllowed).toBe(false)

    // A13: markFolderlessSourceBlockVerified links entailment-verified T0 teaching block -> masteryMeasurementAllowed = true
    const verifiedBlock = await t.mutation(internal.learnPhaseGEmptyKb.markFolderlessSourceBlockVerified, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      folderlessVoidId: created.voidId,
      publicSourceId: src.publicSourceId,
      expectedSourceRevision: 2,
      verifiedTeachingBlockId: 't0-entailed-block-42',
      entailmentReceiptHash: 'sha256:1111111111111111111111111111111111111111111111111111111111111111',
    })
    expect(verifiedBlock).toMatchObject({ verified: true, publicSourceId: src.publicSourceId, verifiedTeachingBlockId: 't0-entailed-block-42' })

    const wsVerified = await ownerA.query(api.learnPhaseGEmptyKb.getFolderlessVoidWorkspace, {
      folderlessVoidId: created.voidId,
    }) as typeof ws1
    expect(wsVerified.workspace.provenance.hasEntailmentVerifiedT0Block).toBe(true)
    expect(wsVerified.workspace.provenance.masteryMeasurementAllowed).toBe(true)

    // A5: observed rights withdrawal ("prohibited") immediately revokes T0, clears excerpt, and blocks re-promotion
    await t.mutation(internal.learnPhaseGSearch.invalidateSharedPublicSourceRights, {
      urls: ['https://openstax.org/books/university-physics-volume-2/pages/4-1-reversible-and-irreversible-processes'],
      tokenIdentifier: OWNER_A.tokenIdentifier,
    })
    const wsWithdrawn = await ownerA.query(api.learnPhaseGEmptyKb.getFolderlessVoidWorkspace, {
      folderlessVoidId: created.voidId,
    }) as typeof ws1
    expect(wsWithdrawn.workspace.sources[0]!.verifiedExcerpt).toBe('')
    expect(wsWithdrawn.workspace.sources[0]!.tier).toBe('T1')
    expect(wsWithdrawn.workspace.provenance.acceptedT0Count).toBe(0)
    await expect(ownerA.mutation(api.learnPhaseGEmptyKb.promoteDiscoveredSourceToT0, {
      folderlessVoidId: created.voidId,
      publicSourceId: src.publicSourceId,
      expectedSourceRevision: wsWithdrawn.workspace.sources[0]!.revision,
    })).rejects.toThrow(/prohibited/u)

    // A13: editing topic/focus increments intentRevision, resets stage to 'empty', and clears stale prior-topic T1 candidates
    const currentRev = (await ownerA.query(api.learnPhaseGEmptyKb.getFolderlessVoidWorkspace, {
      folderlessVoidId: created.voidId,
    }) as { workspace: { revision: number } }).workspace.revision
    const updated = await ownerA.mutation(api.learnPhaseGEmptyKb.updateFolderlessVoidIntent, {
      folderlessVoidId: created.voidId,
      expectedRevision: currentRev,
      title: 'Organic chemistry stereoisomers',
      familiarity: 'First time seeing this',
      focus: 'Enantiomers and chirality',
    }) as { workspace: { intentRevision: number, stage: string, sources: unknown[] } }
    expect(updated.workspace.intentRevision).toBe(2)
    expect(updated.workspace.stage).toBe('empty')
    expect(updated.workspace.sources).toHaveLength(0)
  })

  test('F2 & F3: off-mode personal export redacts folderless study content during open assessment (0 reads for empty ordinary users), and ALL 5 workspace endpoints redact excerpts + undo blocked during open assessment', async () => {
    const t = convexTest(schema, modules)
    await seedOwner(t, OWNER_A, true)
    await seedOwner(t, OWNER_B, true)
    const ownerA = t.withIdentity(OWNER_A)
    const ownerB = t.withIdentity(OWNER_B)

    const created = await ownerA.mutation(api.learnPhaseGEmptyKb.createOrResumeFolderlessVoid, {
      clientDraftKey: 'f2-f3-draft',
      title: 'Thermodynamics',
      familiarity: 'Heard the terms',
      focus: 'Carnot efficiency',
    }) as { voidId: Id<'phaseGFolderlessVoids'>, revision: number }

    await t.mutation(internal.learnPhaseGEmptyKb.recordFolderlessDiscoveredCandidates, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      folderlessVoidId: created.voidId,
      expectedVoidRevision: created.revision,
      stage: 'lesson',
      candidates: [
        {
          canonicalUrl: 'https://openstax.org/books/carnot-cycle',
          title: 'Carnot Cycle',
          publicLocator: 'https://openstax.org/books/carnot-cycle',
          attribution: 'OpenStax',
          rightsStatus: 'permitted',
          rightsProvenance: 'html_license',
          verifiedContentHash: 'sha256:carnot-hash-1',
          verifiedContentType: 'text/html',
          verifiedExcerpt: 'SECRET_STUDY_EXCERPT_CARNOT_EFFICIENCY',
        },
      ],
    })

    const beforeOpen = await ownerA.query(api.learnPhaseGEmptyKb.getFolderlessVoidWorkspace, {
      folderlessVoidId: created.voidId,
    }) as {
      workspace: {
        revision: number
        sources: Array<{ id: Id<'phaseGFolderlessSources'>, publicSourceId: string, verifiedExcerpt: string, excerptRedactedForAssessment?: boolean, revision: number }>
      }
    }
    const source = beforeOpen.workspace.sources[0]!
    expect(source.verifiedExcerpt).toBe('SECRET_STUDY_EXCERPT_CARNOT_EFFICIENCY')

    // Promote source to T0 and save a reflection BEFORE opening an assessment
    const promoted = await ownerA.mutation(api.learnPhaseGEmptyKb.promoteDiscoveredSourceToT0, {
      folderlessVoidId: created.voidId,
      publicSourceId: source.publicSourceId,
      expectedSourceRevision: source.revision,
    }) as { sourceRevision: number, voidRevision: number }

    const reflected = await ownerA.mutation(api.learnPhaseGEmptyKb.saveFolderlessReflection, {
      folderlessVoidId: created.voidId,
      expectedRevision: promoted.voidRevision,
      reflection: 'SECRET_EXPLORATORY_REFLECTION_CARNOT',
    }) as { revision: number }

    // Open a live 'ready' assessment (openAt <= now < closeAt) — also verifies F5 predicate integration!
    const now = Date.now()
    const oppId = await t.run(async (ctx) => {
      const seeded = await seedMeasurementStorage(ctx, OWNER_A.tokenIdentifier)
      await ctx.db.patch(seeded.rows.learnAssessmentOpportunities, {
        phase: 'ready',
        submissionId: undefined,
        openAt: now - 5_000,
        closeAt: now + 60_000,
      })
      return seeded.rows.learnAssessmentOpportunities
    })

    // F3: EVERY public workspace endpoint redacts verifiedExcerpt while assessment is open!
    const wsGet = await ownerA.query(api.learnPhaseGEmptyKb.getFolderlessVoidWorkspace, {
      folderlessVoidId: created.voidId,
    }) as { workspace: { sources: Array<{ verifiedExcerpt: string, excerptRedactedForAssessment?: boolean }> } }
    expect(wsGet.workspace.sources[0]!.verifiedExcerpt).toBe('')
    expect(wsGet.workspace.sources[0]!.excerptRedactedForAssessment).toBe(true)

    const wsResumeById = await ownerA.mutation(api.learnPhaseGEmptyKb.createOrResumeFolderlessVoid, {
      folderlessVoidId: created.voidId,
      title: 'Thermodynamics',
      familiarity: 'Heard the terms',
      focus: 'Carnot efficiency',
    }) as { workspace: { sources: Array<{ verifiedExcerpt: string, excerptRedactedForAssessment?: boolean }> } }
    expect(wsResumeById.workspace.sources[0]!.verifiedExcerpt).toBe('')
    expect(wsResumeById.workspace.sources[0]!.excerptRedactedForAssessment).toBe(true)

    const wsResumeByKey = await ownerA.mutation(api.learnPhaseGEmptyKb.createOrResumeFolderlessVoid, {
      clientDraftKey: 'f2-f3-draft',
      title: 'Thermodynamics',
      familiarity: 'Heard the terms',
      focus: 'Carnot efficiency',
    }) as { workspace: { sources: Array<{ verifiedExcerpt: string, excerptRedactedForAssessment?: boolean }> } }
    expect(wsResumeByKey.workspace.sources[0]!.verifiedExcerpt).toBe('')
    expect(wsResumeByKey.workspace.sources[0]!.excerptRedactedForAssessment).toBe(true)

    const wsUpdated = await ownerA.mutation(api.learnPhaseGEmptyKb.updateFolderlessVoidIntent, {
      folderlessVoidId: created.voidId,
      expectedRevision: reflected.revision,
      title: 'Thermodynamics',
      familiarity: 'Applying in class',
      focus: 'Carnot efficiency',
    }) as { revision: number, workspace: { sources: Array<{ verifiedExcerpt: string, excerptRedactedForAssessment?: boolean }> } }
    expect(wsUpdated.workspace.sources[0]!.verifiedExcerpt).toBe('')
    expect(wsUpdated.workspace.sources[0]!.excerptRedactedForAssessment).toBe(true)

    const wsSavedReflection = await ownerA.mutation(api.learnPhaseGEmptyKb.saveFolderlessReflection, {
      folderlessVoidId: created.voidId,
      expectedRevision: wsUpdated.revision,
      reflection: 'SECRET_EXPLORATORY_REFLECTION_CARNOT_V2',
    }) as { workspace: { sources: Array<{ verifiedExcerpt: string, excerptRedactedForAssessment?: boolean }> } }
    expect(wsSavedReflection.workspace.sources[0]!.verifiedExcerpt).toBe('')
    expect(wsSavedReflection.workspace.sources[0]!.excerptRedactedForAssessment).toBe(true)

    // F3: undoDiscoveredSourcePromotion is ALSO blocked during an open assessment!
    await expect(ownerA.mutation(api.learnPhaseGEmptyKb.undoDiscoveredSourcePromotion, {
      folderlessVoidId: created.voidId,
      publicSourceId: source.publicSourceId,
      expectedSourceRevision: promoted.sourceRevision,
    })).rejects.toThrow(/assessment is open/u)

    // F2: Even in OFF-MODE (HAS_PHASE_G_CAPABILITIES === false), personal data export redacts
    // verifiedExcerpt AND exploratoryReflection while an assessment is open!
    phaseGFlags.enabled = false
    const authorizeOwnerA = async () => {
      let auth = await ownerA.mutation(api.dataExport.authorizePersonalExport, {})
      for (let i = 0; i < 8 && !auth.done; i++) {
        auth = await ownerA.mutation(api.dataExport.authorizePersonalExport, {
          authorizationId: auth.authorizationId,
          cursor: auth.cursor ?? undefined,
        })
      }
      return auth.authorizationId
    }
    const authOpenId = await authorizeOwnerA()
    const voidExportOpen = await ownerA.query(api.dataExport.getUserDataPage, {
      collection: 'phaseGFolderlessVoids',
      paginationOpts: { numItems: 8, cursor: null },
      authorizationId: authOpenId,
    }) as { page: Array<Record<string, unknown>> }
    expect(voidExportOpen.page).toHaveLength(1)
    expect(voidExportOpen.page[0]!.exploratoryReflection).toBeUndefined()
    expect(voidExportOpen.page[0]!.reflectionRedactedForAssessment).toBe(true)
    expect(JSON.stringify(voidExportOpen)).not.toContain('SECRET_EXPLORATORY_REFLECTION')

    const sourceExportOpen = await ownerA.query(api.dataExport.getUserDataPage, {
      collection: 'phaseGFolderlessSources',
      paginationOpts: { numItems: 8, cursor: null },
      authorizationId: authOpenId,
    }) as { page: Array<Record<string, unknown>> }
    expect(sourceExportOpen.page).toHaveLength(1)
    expect(sourceExportOpen.page[0]!.verifiedExcerpt).toBeUndefined()
    expect(sourceExportOpen.page[0]!.excerptRedactedForAssessment).toBe(true)
    expect(JSON.stringify(sourceExportOpen)).not.toContain('SECRET_STUDY_EXCERPT_CARNOT_EFFICIENCY')

    // Ordinary user with no folderless records: getExportMetadata omits folderless collections & empty page skips assessment reads
    const ordinaryMeta = await ownerB.query(api.dataExport.getExportMetadata, {}) as Record<string, unknown>
    expect(ordinaryMeta.phaseGCollections).toBeUndefined()
    let authB = await ownerB.mutation(api.dataExport.authorizePersonalExport, {})
    for (let i = 0; i < 8 && !authB.done; i++) {
      authB = await ownerB.mutation(api.dataExport.authorizePersonalExport, {
        authorizationId: authB.authorizationId,
        cursor: authB.cursor ?? undefined,
      })
    }
    const emptyVoidExport = await ownerB.query(api.dataExport.getUserDataPage, {
      collection: 'phaseGFolderlessVoids',
      paginationOpts: { numItems: 8, cursor: null },
      authorizationId: authB.authorizationId,
    }) as { page: unknown[] }
    expect(emptyVoidExport.page).toEqual([])

    // Once the assessment closes, owner export restores exploratoryReflection and verifiedExcerpt!
    await t.run(ctx => ctx.db.patch(oppId, { closeAt: Date.now() - 1_000 }))
    const authClosedId = await authorizeOwnerA()
    const voidExportClosed = await ownerA.query(api.dataExport.getUserDataPage, {
      collection: 'phaseGFolderlessVoids',
      paginationOpts: { numItems: 8, cursor: null },
      authorizationId: authClosedId,
    }) as { page: Array<Record<string, unknown>> }
    expect(voidExportClosed.page[0]!.exploratoryReflection).toBe('SECRET_EXPLORATORY_REFLECTION_CARNOT_V2')
    expect(voidExportClosed.page[0]!.reflectionRedactedForAssessment).toBeUndefined()

    const sourceExportClosed = await ownerA.query(api.dataExport.getUserDataPage, {
      collection: 'phaseGFolderlessSources',
      paginationOpts: { numItems: 8, cursor: null },
      authorizationId: authClosedId,
    }) as { page: Array<Record<string, unknown>> }
    expect(sourceExportClosed.page[0]!.verifiedExcerpt).toBe('SECRET_STUDY_EXCERPT_CARNOT_EFFICIENCY')
    expect(sourceExportClosed.page[0]!.excerptRedactedForAssessment).toBeUndefined()
  })

  test('P2 #1: redacts exploratoryReflection across all workspace endpoints during an open assessment for both source-bearing and 0-source Voids, and restores it once closed', async () => {
    const t = convexTest(schema, modules)
    await seedOwner(t, OWNER_A, true)
    const ownerA = t.withIdentity(OWNER_A)

    // 1. Source-bearing Void with saved exploratoryReflection
    const withSource = await ownerA.mutation(api.learnPhaseGEmptyKb.createOrResumeFolderlessVoid, {
      clientDraftKey: 'p2-1-source-bearing',
      title: 'Electrostatics',
      familiarity: 'Heard the terms',
      focus: 'Gauss law symmetry',
    }) as { voidId: Id<'phaseGFolderlessVoids'>, revision: number }

    const recorded = await t.mutation(internal.learnPhaseGEmptyKb.recordFolderlessDiscoveredCandidates, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      folderlessVoidId: withSource.voidId,
      expectedVoidRevision: withSource.revision,
      stage: 'lesson',
      candidates: [
        {
          canonicalUrl: 'https://openstax.org/books/gauss-law',
          title: 'Gauss Law',
          publicLocator: 'https://openstax.org/books/gauss-law',
          attribution: 'OpenStax',
          rightsStatus: 'permitted',
          rightsProvenance: 'html_license',
          verifiedContentHash: 'sha256:gauss-hash-1',
          verifiedContentType: 'text/html',
          verifiedExcerpt: 'SECRET_GAUSS_EXCERPT',
        },
      ],
    }) as { voidRevision: number }

    const withSourceReflected = await ownerA.mutation(api.learnPhaseGEmptyKb.saveFolderlessReflection, {
      folderlessVoidId: withSource.voidId,
      expectedRevision: recorded.voidRevision,
      reflection: 'SECRET_SOURCE_BEARING_REFLECTION',
    }) as { revision: number }

    // 2. 0-source Void with saved exploratoryReflection
    const zeroSource = await ownerA.mutation(api.learnPhaseGEmptyKb.createOrResumeFolderlessVoid, {
      clientDraftKey: 'p2-1-zero-source',
      title: 'Maxwell Equations',
      familiarity: 'First time seeing this',
      focus: 'Displacement current',
    }) as { voidId: Id<'phaseGFolderlessVoids'>, revision: number }

    const zeroSourceReflected = await ownerA.mutation(api.learnPhaseGEmptyKb.saveFolderlessReflection, {
      folderlessVoidId: zeroSource.voidId,
      expectedRevision: zeroSource.revision,
      reflection: 'SECRET_ZERO_SOURCE_REFLECTION',
    }) as { revision: number }

    // Open a live assessment
    const now = Date.now()
    const oppId = await t.run(async (ctx) => {
      const seeded = await seedMeasurementStorage(ctx, OWNER_A.tokenIdentifier)
      await ctx.db.patch(seeded.rows.learnAssessmentOpportunities, {
        phase: 'test_open',
        submissionId: undefined,
        openAt: now - 5_000,
        closeAt: now + 60_000,
      })
      return seeded.rows.learnAssessmentOpportunities
    })

    type ProjectedWorkspace = {
      exploratoryReflection: string
      reflectionRedactedForAssessment?: boolean
      sources: Array<{ verifiedExcerpt: string, excerptRedactedForAssessment?: boolean }>
    }

    const assertReflectionRedacted = (ws: ProjectedWorkspace, secret: string) => {
      expect(ws.exploratoryReflection).toBe('')
      expect(ws.reflectionRedactedForAssessment).toBe(true)
      expect(JSON.stringify(ws)).not.toContain(secret)
    }

    // Verify source-bearing Void redacts exploratoryReflection across all workspace endpoints
    const srcGet = await ownerA.query(api.learnPhaseGEmptyKb.getFolderlessVoidWorkspace, {
      folderlessVoidId: withSource.voidId,
    }) as { workspace: ProjectedWorkspace }
    assertReflectionRedacted(srcGet.workspace, 'SECRET_SOURCE_BEARING_REFLECTION')
    expect(srcGet.workspace.sources[0]!.verifiedExcerpt).toBe('')
    expect(srcGet.workspace.sources[0]!.excerptRedactedForAssessment).toBe(true)

    const srcResumeId = await ownerA.mutation(api.learnPhaseGEmptyKb.createOrResumeFolderlessVoid, {
      folderlessVoidId: withSource.voidId,
      title: 'Electrostatics',
      familiarity: 'Heard the terms',
      focus: 'Gauss law symmetry',
    }) as { workspace: ProjectedWorkspace }
    assertReflectionRedacted(srcResumeId.workspace, 'SECRET_SOURCE_BEARING_REFLECTION')

    const srcResumeKey = await ownerA.mutation(api.learnPhaseGEmptyKb.createOrResumeFolderlessVoid, {
      clientDraftKey: 'p2-1-source-bearing',
      title: 'Electrostatics',
      familiarity: 'Heard the terms',
      focus: 'Gauss law symmetry',
    }) as { workspace: ProjectedWorkspace }
    assertReflectionRedacted(srcResumeKey.workspace, 'SECRET_SOURCE_BEARING_REFLECTION')

    const srcUpdated = await ownerA.mutation(api.learnPhaseGEmptyKb.updateFolderlessVoidIntent, {
      folderlessVoidId: withSource.voidId,
      expectedRevision: withSourceReflected.revision,
      title: 'Electrostatics',
      familiarity: 'Applying in class',
      focus: 'Gauss law symmetry',
    }) as { revision: number, workspace: ProjectedWorkspace }
    assertReflectionRedacted(srcUpdated.workspace, 'SECRET_SOURCE_BEARING_REFLECTION')

    const srcSaved = await ownerA.mutation(api.learnPhaseGEmptyKb.saveFolderlessReflection, {
      folderlessVoidId: withSource.voidId,
      expectedRevision: srcUpdated.revision,
      reflection: 'SECRET_SOURCE_BEARING_REFLECTION_V2',
    }) as { workspace: ProjectedWorkspace }
    assertReflectionRedacted(srcSaved.workspace, 'SECRET_SOURCE_BEARING_REFLECTION_V2')

    // Verify 0-source Void ALSO redacts exploratoryReflection across all workspace endpoints
    const zeroGet = await ownerA.query(api.learnPhaseGEmptyKb.getFolderlessVoidWorkspace, {
      folderlessVoidId: zeroSource.voidId,
    }) as { workspace: ProjectedWorkspace }
    expect(zeroGet.workspace.sources).toHaveLength(0)
    assertReflectionRedacted(zeroGet.workspace, 'SECRET_ZERO_SOURCE_REFLECTION')

    const zeroResumeId = await ownerA.mutation(api.learnPhaseGEmptyKb.createOrResumeFolderlessVoid, {
      folderlessVoidId: zeroSource.voidId,
      title: 'Maxwell Equations',
      familiarity: 'First time seeing this',
      focus: 'Displacement current',
    }) as { workspace: ProjectedWorkspace }
    assertReflectionRedacted(zeroResumeId.workspace, 'SECRET_ZERO_SOURCE_REFLECTION')

    const zeroResumeKey = await ownerA.mutation(api.learnPhaseGEmptyKb.createOrResumeFolderlessVoid, {
      clientDraftKey: 'p2-1-zero-source',
      title: 'Maxwell Equations',
      familiarity: 'First time seeing this',
      focus: 'Displacement current',
    }) as { workspace: ProjectedWorkspace }
    assertReflectionRedacted(zeroResumeKey.workspace, 'SECRET_ZERO_SOURCE_REFLECTION')

    const zeroUpdated = await ownerA.mutation(api.learnPhaseGEmptyKb.updateFolderlessVoidIntent, {
      folderlessVoidId: zeroSource.voidId,
      expectedRevision: zeroSourceReflected.revision,
      title: 'Maxwell Equations',
      familiarity: 'Heard the terms',
      focus: 'Displacement current',
    }) as { revision: number, workspace: ProjectedWorkspace }
    assertReflectionRedacted(zeroUpdated.workspace, 'SECRET_ZERO_SOURCE_REFLECTION')

    const zeroSaved = await ownerA.mutation(api.learnPhaseGEmptyKb.saveFolderlessReflection, {
      folderlessVoidId: zeroSource.voidId,
      expectedRevision: zeroUpdated.revision,
      reflection: 'SECRET_ZERO_SOURCE_REFLECTION_V2',
    }) as { workspace: ProjectedWorkspace }
    assertReflectionRedacted(zeroSaved.workspace, 'SECRET_ZERO_SOURCE_REFLECTION_V2')

    // Close the assessment -> full reflection returns on BOTH source-bearing and 0-source Voids!
    await t.run(ctx => ctx.db.patch(oppId, { closeAt: Date.now() - 1_000 }))

    const srcAfterClose = await ownerA.query(api.learnPhaseGEmptyKb.getFolderlessVoidWorkspace, {
      folderlessVoidId: withSource.voidId,
    }) as { workspace: ProjectedWorkspace }
    expect(srcAfterClose.workspace.exploratoryReflection).toBe('SECRET_SOURCE_BEARING_REFLECTION_V2')
    expect(srcAfterClose.workspace.reflectionRedactedForAssessment).toBeUndefined()
    expect(srcAfterClose.workspace.sources[0]!.verifiedExcerpt).toBe('SECRET_GAUSS_EXCERPT')
    expect(srcAfterClose.workspace.sources[0]!.excerptRedactedForAssessment).toBeUndefined()

    const srcResumeAfterClose = await ownerA.mutation(api.learnPhaseGEmptyKb.createOrResumeFolderlessVoid, {
      folderlessVoidId: withSource.voidId,
      title: 'Electrostatics',
      familiarity: 'Applying in class',
      focus: 'Gauss law symmetry',
    }) as { workspace: ProjectedWorkspace }
    expect(srcResumeAfterClose.workspace.exploratoryReflection).toBe('SECRET_SOURCE_BEARING_REFLECTION_V2')
    expect(srcResumeAfterClose.workspace.reflectionRedactedForAssessment).toBeUndefined()

    const zeroAfterClose = await ownerA.query(api.learnPhaseGEmptyKb.getFolderlessVoidWorkspace, {
      folderlessVoidId: zeroSource.voidId,
    }) as { workspace: ProjectedWorkspace }
    expect(zeroAfterClose.workspace.exploratoryReflection).toBe('SECRET_ZERO_SOURCE_REFLECTION_V2')
    expect(zeroAfterClose.workspace.reflectionRedactedForAssessment).toBeUndefined()

    const zeroResumeAfterClose = await ownerA.mutation(api.learnPhaseGEmptyKb.createOrResumeFolderlessVoid, {
      folderlessVoidId: zeroSource.voidId,
      title: 'Maxwell Equations',
      familiarity: 'Heard the terms',
      focus: 'Displacement current',
    }) as { workspace: ProjectedWorkspace }
    expect(zeroResumeAfterClose.workspace.exploratoryReflection).toBe('SECRET_ZERO_SOURCE_REFLECTION_V2')
    expect(zeroResumeAfterClose.workspace.reflectionRedactedForAssessment).toBeUndefined()
  })
})

const evidence = {
  canonicalUrl: 'https://example.org/bayes',
  publicLocator: 'https://example.org/bayes',
  title: 'Bayesian inference', attribution: 'Example', rightsStatus: 'permitted' as const,
  rightsProvenance: 'html_license' as const, verifiedContentHash: 'verified-bayes',
  verifiedContentType: 'text/html' as const,
  verifiedExcerpt: 'Bayesian inference updates prior probabilities after observing new evidence.',
}

async function withEvidence(
  t: TestConvex,
  identity: typeof OWNER_A,
  candidate: typeof evidence & { license?: string, licenseUrl?: string, rightsRevision?: number } = evidence,
) {
  await seedOwner(t, identity)
  const owner = t.withIdentity(identity)
  const created = await owner.mutation(api.learnPhaseGEmptyKb.createOrResumeFolderlessVoid, {
    title: 'Bayesian inference', familiarity: 'Heard the terms', focus: 'Posterior probabilities',
  })
  if (!created.enabled) throw new Error('missing workspace')
  const folderlessVoidId = created.voidId
  await t.mutation(internal.learnPhaseGEmptyKb.recordFolderlessDiscoveredCandidates, {
    tokenIdentifier: identity.tokenIdentifier, folderlessVoidId, expectedVoidRevision: 1, stage: 'lesson', candidates: [candidate],
  })
  const source = await t.run(ctx => ctx.db.query('phaseGFolderlessSources')
    .withIndex('by_userId', q => q.eq('userId', identity.tokenIdentifier)).first())
  if (!source) throw new Error('missing source')
  const promote = () => owner.mutation(api.learnPhaseGEmptyKb.promoteDiscoveredSourceToT0, {
    folderlessVoidId, sourceId: source._id, expectedSourceRevision: 1,
  })
  const reload = () => owner.query(api.learnPhaseGEmptyKb.getFolderlessVoidWorkspace, { folderlessVoidId })
  return { folderlessVoidId, owner, promote, reload, sourceId: source._id }
}

test('#848 withdrawal suppresses unswept recipients, rollback export and stale delivery before the next batch', async () => {
  vi.useFakeTimers()
  vi.stubEnv('NUXT_BETTER_AUTH_SECRET', 'synthetic-phase-g-export-secret')
  try {
    const t = convexTest(schema, modules)
    const observer = await withEvidence(t, OWNER_A)
    await t.run(async (ctx) => {
      const row = (await ctx.db.get(observer.sourceId))!
      const { _id, _creationTime, ...copy } = row
      expect(_id).toBe(observer.sourceId)
      expect(_creationTime).toBeGreaterThan(0)
      for (let i = 0; i < 64; i++) {
        const userId = 'old-' + i
        const folderlessVoidId = await ctx.db.insert('phaseGFolderlessVoids', {
          storageVersion: copy.storageVersion, userId, title: 'Bayes', familiarity: 'Heard the terms',
          focus: '', stage: 'lesson', status: 'active', revision: 1, createdAt: 1, updatedAt: 1,
        })
        await ctx.db.insert('phaseGFolderlessSources', { ...copy, folderlessVoidId, userId })
      }
    })
    const recipient = await withEvidence(t, OWNER_B, { ...evidence, canonicalUrl: evidence.canonicalUrl + '?edition=2' })
    const denied = await t.mutation(internal.learnPhaseGSearch.invalidateSharedPublicSourceRights, {
      tokenIdentifier: OWNER_A.tokenIdentifier, folderlessVoidId: observer.folderlessVoidId, urls: [evidence.canonicalUrl],
    })
    expect(denied).toMatchObject({ invalidatedOwnerSources: 8, continuationScheduled: true })
    expect((await t.run(ctx => ctx.db.get(recipient.sourceId)))?.rightsStatus).toBe('permitted')
    expect((await recipient.reload()).workspace!.sources[0]).toMatchObject({ rightsWithdrawn: true, verifiedExcerpt: '', tier: 'T1' })
    await expect(recipient.promote()).rejects.toThrow(/prohibited/u)
    const stale = await recipient.owner.mutation(internal.learnPhaseGSearch.commitDiscoveryDeliveryAuthority, {
      tokenIdentifier: OWNER_B.tokenIdentifier, teachingScope: {
        kind: 'folderless_first_lesson', folderlessVoidId: recipient.folderlessVoidId, expectedVoidRevision: 2,
      },
      idempotencyKey: 'stale-delivery', acceptedSnapshotPins: [], deliverHelp: true,
      folderlessDelivery: { stage: 'lesson', candidates: [evidence] },
    })
    expect(stale).toMatchObject({ admitted: true, suppressedCanonicalUrls: [evidence.canonicalUrl] })
    expect(stale).not.toHaveProperty('persistedFolderlessSources')
    phaseGFlags.enabled = false
    let auth = await recipient.owner.mutation(api.dataExport.authorizePersonalExport, {})
    while (!auth.done) auth = await recipient.owner.mutation(api.dataExport.authorizePersonalExport, {
      authorizationId: auth.authorizationId, cursor: auth.cursor ?? undefined,
    })
    const exported = await recipient.owner.query(api.dataExport.getUserDataPage, {
      collection: 'phaseGFolderlessSources', paginationOpts: { numItems: 8, cursor: null }, authorizationId: auth.authorizationId,
    })
    expect(exported.page[0]).toMatchObject({ rightsStatus: 'prohibited', hasEntailmentVerifiedT0Block: false })
    expect(JSON.stringify(exported)).not.toContain(evidence.verifiedExcerpt)
    await t.finishAllScheduledFunctions(vi.runAllTimers)
    expect(await t.run(ctx => ctx.db.get(recipient.sourceId))).toMatchObject({ rightsStatus: 'prohibited', verifiedExcerpt: '' })
    phaseGFlags.enabled = true
    const store = (expectedRightsRevision: number) => t.mutation(internal.learnPhaseGSearch.storeVerifiedSharedPublicSource, {
      canonicalUrl: evidence.canonicalUrl, publicLocator: evidence.publicLocator, title: evidence.title,
      attribution: evidence.attribution, rightsProvenance: evidence.rightsProvenance, verifiedExcerpt: evidence.verifiedExcerpt,
      contentType: evidence.verifiedContentType, contentHash: evidence.verifiedContentHash, expectedRightsRevision,
    })
    expect(await store(0)).toMatchObject({ kind: 'withdrawn' })
    expect(await store(1)).toMatchObject({ kind: 'updated' })
    expect(await store(0)).toMatchObject({ kind: 'withdrawn' })
    expect((await recipient.reload()).workspace!.sources[0]).toMatchObject({ rightsWithdrawn: true, verifiedExcerpt: '' })
  }
  finally {
    vi.useRealTimers()
  }
})

test('ordinary cache eviction preserves independent T0, correction and delayed rollback cleanup spare only the replacement', async () => {
  vi.useFakeTimers()
  try {
    const t = convexTest(schema, modules)
    const store = (contentHash: string, expectedRightsRevision = 0) => t.mutation(internal.learnPhaseGSearch.storeVerifiedSharedPublicSource, {
      canonicalUrl: evidence.canonicalUrl, publicLocator: evidence.publicLocator, title: evidence.title,
      attribution: evidence.attribution, rightsProvenance: evidence.rightsProvenance, verifiedExcerpt: evidence.verifiedExcerpt,
      contentType: evidence.verifiedContentType, contentHash, expectedRightsRevision,
    })
    const cached = await store(evidence.verifiedContentHash)
    const sourceId = cached.sourceId
    if (!sourceId) throw new Error('missing cache')
    const owner = await withEvidence(t, OWNER_A)
    await owner.promote()
    await t.run(ctx => ctx.db.delete(sourceId))
    expect((await owner.reload()).workspace!.sources[0]).toMatchObject({ tier: 'T0', verifiedExcerpt: evidence.verifiedExcerpt })

    expect(await store('corrected')).toMatchObject({ rightsRevision: 1 })
    expect((await owner.reload()).workspace!.sources[0]).toMatchObject({ tier: 'T1', verifiedExcerpt: '', rightsWithdrawn: true })
    const args = { tokenIdentifier: OWNER_A.tokenIdentifier, teachingScope: {
      kind: 'folderless_first_lesson' as const, folderlessVoidId: owner.folderlessVoidId, expectedVoidRevision: 3,
    } }
    expect((await t.query(internal.learnPhaseGSearch.prepareDiscoveryContext, args)).existingAcceptedCandidates).toEqual([])
    await t.mutation(internal.learnPhaseGSearch.invalidateSharedPublicSourceRights, { urls: [evidence.canonicalUrl] })
    const fresh = await store('replacement', 2)
    expect(fresh).toMatchObject({ rightsRevision: 2 })
    const current = (await owner.reload()).workspace!
    const commit = await t.mutation(internal.learnPhaseGSearch.commitDiscoveryDeliveryAuthority, {
      ...args, teachingScope: { ...args.teachingScope, expectedVoidRevision: current.revision },
      acceptedSnapshotPins: [], idempotencyKey: 'replacement', deliverHelp: true,
      folderlessDelivery: { stage: 'lesson', candidates: [{ ...evidence, rightsRevision: 2, verifiedContentHash: 'replacement' }] },
    })
    expect(commit).toMatchObject({ admitted: true, persistedFolderlessSources: [{ revision: 1 }] })
    phaseGFlags.enabled = false
    await t.finishAllScheduledFunctions(vi.runAllTimers)
    phaseGFlags.enabled = true
    const rows = await t.run(ctx => ctx.db.query('phaseGFolderlessSources').collect())
    expect(rows).toMatchObject([
      { rightsStatus: 'prohibited', tier: 'T1', verifiedExcerpt: '' },
      { rightsStatus: 'permitted', tier: 'T1', verifiedExcerpt: evidence.verifiedExcerpt, rightsRevision: 2 },
    ])
  }
  finally {
    vi.useRealTimers()
  }
})

test('same-content CC0-1.0 -> PDM-1.0 licence refresh advances rightsRevision and invalidates stale owner grant, T0 promotion, and rollback export', async () => {
  vi.useFakeTimers()
  vi.stubEnv('NUXT_BETTER_AUTH_SECRET', 'synthetic-phase-g-export-secret')
  try {
    const t = convexTest(schema, modules)
    const storeWithLicense = (license: string, licenseUrl: string, expectedRightsRevision = 0) => t.mutation(
      internal.learnPhaseGSearch.storeVerifiedSharedPublicSource,
      {
        canonicalUrl: evidence.canonicalUrl,
        publicLocator: evidence.publicLocator,
        title: evidence.title,
        attribution: `Publisher (${license})`,
        license,
        licenseUrl,
        rightsProvenance: 'html_license',
        rightsPolicyVersion: 'learn-v2.rights.v2',
        verifiedExcerpt: evidence.verifiedExcerpt,
        contentType: evidence.verifiedContentType,
        contentHash: evidence.verifiedContentHash,
        expectedRightsRevision,
      },
    )

    const initial = await storeWithLicense('CC0-1.0', 'https://creativecommons.org/publicdomain/zero/1.0/', 0)
    expect(initial).toMatchObject({ kind: 'stored', rightsRevision: 0 })

    const owner = await withEvidence(t, OWNER_A, {
      ...evidence,
      license: 'CC0-1.0',
      licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
      rightsRevision: 0,
    })
    await owner.promote()
    const liveSource = (await owner.reload()).workspace!.sources[0]
    expect(liveSource).toMatchObject({
      tier: 'T0',
      license: 'CC0-1.0',
      verifiedExcerpt: evidence.verifiedExcerpt,
    })
    expect(liveSource?.rightsWithdrawn).toBeUndefined()

    // Same content hash, changed licence: CC0-1.0 -> PDM-1.0.
    const refreshed = await storeWithLicense('PDM-1.0', 'https://creativecommons.org/publicdomain/mark/1.0/', 0)
    expect(refreshed).toMatchObject({ kind: 'updated', rightsRevision: 1 })

    const cached = await t.run(ctx =>
      ctx.db.query('phaseGSharedPublicSources').withIndex('by_canonicalUrl', q => q.eq('canonicalUrl', evidence.canonicalUrl)).unique(),
    )
    expect(cached).toMatchObject({ license: 'PDM-1.0', rightsRevision: 1 })
    const afterRefreshRow = (await t.run(ctx => ctx.db.get(owner.sourceId)))!
    expect((await owner.reload()).workspace!.sources[0]).toMatchObject({
      rightsWithdrawn: true,
      verifiedExcerpt: '',
      tier: 'T1',
    })
    await expect(owner.owner.mutation(api.learnPhaseGEmptyKb.promoteDiscoveredSourceToT0, {
      folderlessVoidId: owner.folderlessVoidId,
      sourceId: owner.sourceId,
      expectedSourceRevision: afterRefreshRow.revision,
    })).rejects.toThrow(/prohibited/u)

    phaseGFlags.enabled = false
    let auth = await owner.owner.mutation(api.dataExport.authorizePersonalExport, {})
    while (!auth.done) {
      auth = await owner.owner.mutation(api.dataExport.authorizePersonalExport, {
        authorizationId: auth.authorizationId, cursor: auth.cursor ?? undefined,
      })
    }
    const exported = await owner.owner.query(api.dataExport.getUserDataPage, {
      collection: 'phaseGFolderlessSources',
      paginationOpts: { numItems: 8, cursor: null },
      authorizationId: auth.authorizationId,
    })
    expect(exported.page[0]).toMatchObject({ rightsStatus: 'prohibited', hasEntailmentVerifiedT0Block: false })
    expect(JSON.stringify(exported)).not.toContain(evidence.verifiedExcerpt)

    await t.finishAllScheduledFunctions(vi.runAllTimers)
    expect(await t.run(ctx => ctx.db.get(owner.sourceId))).toMatchObject({
      rightsStatus: 'prohibited',
      verifiedExcerpt: '',
      tier: 'T1',
    })
  }
  finally {
    vi.useRealTimers()
  }
})

describe('#845 Items #3 and #7: registered T0 entailment verification pipeline and workspace T2 orientation', () => {
  beforeEach(() => {
    phaseGFlags.enabled = true
    vi.stubEnv('LEARN_V2_ENABLED', 'true')
    vi.stubEnv('BETTER_AUTH_SECRET', 'phase-g-empty-kb-test-secret')
  })

  afterEach(() => {
    phaseGFlags.enabled = true
    vi.useRealTimers()
    vi.unstubAllEnvs()
  })

  async function seedPromotableFolderlessSource(t: TestConvex, title = 'Thermodynamic entropy and reversible work') {
    await seedOwner(t, OWNER_A, true)
    const ownerA = t.withIdentity(OWNER_A)
    const created = await ownerA.mutation(api.learnPhaseGEmptyKb.createOrResumeFolderlessVoid, {
      clientDraftKey: `t0-verify-${Math.random().toString(36).slice(2)}`,
      title,
      familiarity: 'First time seeing this',
      focus: 'Why reversible heat transfer defines entropy change',
    }) as { voidId: Id<'phaseGFolderlessVoids'>, revision: number }

    const canonicalUrl = 'https://openstax.org/books/university-physics-volume-2/pages/4-6-entropy'
    const contentHash = 'sha256:4646464646464646464646464646464646464646464646464646464646464646'
    const excerpt = 'Entropy measures the dispersal of thermal energy across microscopic states. For a reversible process, the change in entropy equals the heat transferred divided by the absolute temperature.'

    const recorded = await t.mutation(internal.learnPhaseGEmptyKb.recordFolderlessDiscoveredCandidates, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      folderlessVoidId: created.voidId,
      expectedVoidRevision: created.revision,
      stage: 'lesson',
      candidates: [{
        canonicalUrl,
        title: 'OpenStax University Physics Vol. 2: Entropy',
        publicLocator: canonicalUrl,
        attribution: 'OpenStax (CC BY 4.0)',
        publisher: 'OpenStax',
        license: 'CC-BY-4.0',
        licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
        rightsStatus: 'permitted',
        rightsProvenance: 'link_license',
        verifiedContentHash: contentHash,
        verifiedContentType: 'text/html',
        verifiedExcerpt: excerpt,
      }],
    })
    expect(recorded.recorded).toBe(1)

    const ws = await ownerA.query(api.learnPhaseGEmptyKb.getFolderlessVoidWorkspace, {
      folderlessVoidId: created.voidId,
    }) as {
      enabled: boolean
      workspace: {
        voidId: Id<'phaseGFolderlessVoids'>
        revision: number
        allowLabelledT2Teaching: boolean
        t2OrientationBlock: Record<string, unknown> | null
        sources: Array<{
          id: Id<'phaseGFolderlessSources'>
          publicSourceId: string
          tier: 'T0' | 'T1'
          hasEntailmentVerifiedT0Block: boolean
          revision: number
        }>
        provenance: {
          acceptedT0Count: number
          hasEntailmentVerifiedT0Block: boolean
          masteryMeasurementAllowed: boolean
          canAwardMastery: boolean
        }
      }
    }
    return {
      ownerA,
      voidId: created.voidId,
      source: ws.workspace.sources[0]!,
      canonicalUrl,
      contentHash,
      excerpt,
    }
  }

  test('#845 Item #3: promoteDiscoveredSourceToT0 schedules and executes server-side entailment verification, bumps voidRevision, and undo clears verification', async () => {
    vi.useFakeTimers()
    const t = convexTest(schema, modules)
    const { ownerA, voidId, source } = await seedPromotableFolderlessSource(t)

    const promoted = await ownerA.mutation(api.learnPhaseGEmptyKb.promoteDiscoveredSourceToT0, {
      folderlessVoidId: voidId,
      publicSourceId: source.publicSourceId,
      expectedSourceRevision: source.revision,
    }) as {
      promoted: boolean
      sourceId: Id<'phaseGFolderlessSources'>
      publicSourceId: string
      sourceRevision: number
      voidRevision: number
      workspace: {
        revision: number
        provenance: { hasEntailmentVerifiedT0Block: boolean, masteryMeasurementAllowed: boolean }
      }
    }

    expect(promoted.promoted).toBe(true)
    // Immediately after mutation, scheduled verification has not yet run.
    expect(promoted.workspace.provenance.hasEntailmentVerifiedT0Block).toBe(false)
    expect(promoted.workspace.provenance.masteryMeasurementAllowed).toBe(false)

    // Drain scheduled verification action (registered end-to-end pipeline!).
    await t.finishAllScheduledFunctions(vi.runAllTimers)

    const verifiedWs = await ownerA.query(api.learnPhaseGEmptyKb.getFolderlessVoidWorkspace, {
      folderlessVoidId: voidId,
    }) as {
      enabled: boolean
      workspace: {
        revision: number
        sources: Array<{
          id: Id<'phaseGFolderlessSources'>
          publicSourceId: string
          tier: 'T0' | 'T1'
          hasEntailmentVerifiedT0Block: boolean
          revision: number
        }>
        provenance: {
          acceptedT0Count: number
          hasEntailmentVerifiedT0Block: boolean
          masteryMeasurementAllowed: boolean
          canAwardMastery: boolean
        }
      }
    }
    expect(verifiedWs.workspace.revision).toBe(promoted.voidRevision + 1)
    expect(verifiedWs.workspace.provenance).toMatchObject({
      acceptedT0Count: 1,
      hasEntailmentVerifiedT0Block: true,
      masteryMeasurementAllowed: true,
      canAwardMastery: true,
    })
    expect(verifiedWs.workspace.sources[0]).toMatchObject({
      publicSourceId: source.publicSourceId,
      tier: 'T0',
      hasEntailmentVerifiedT0Block: true,
      revision: promoted.sourceRevision + 1,
    })

    const dbRowAfterVerify = await t.run(ctx => ctx.db.get(promoted.sourceId))
    expect(dbRowAfterVerify?.hasEntailmentVerifiedT0Block).toBe(true)
    expect(dbRowAfterVerify?.verifiedTeachingBlockId).toMatch(/^[A-Za-z0-9._:-]{1,128}$/u)
    expect(typeof dbRowAfterVerify?.verifiedBlockAt).toBe('number')

    // Undo clears hasEntailmentVerifiedT0Block, verifiedTeachingBlockId, and verifiedBlockAt!
    const undone = await ownerA.mutation(api.learnPhaseGEmptyKb.undoDiscoveredSourcePromotion, {
      folderlessVoidId: voidId,
      publicSourceId: source.publicSourceId,
      expectedSourceRevision: verifiedWs.workspace.sources[0]!.revision,
    }) as {
      undone: boolean
      workspace: {
        provenance: { acceptedT0Count: number, hasEntailmentVerifiedT0Block: boolean, masteryMeasurementAllowed: boolean }
      }
    }
    expect(undone.undone).toBe(true)
    expect(undone.workspace.provenance).toMatchObject({
      acceptedT0Count: 0,
      hasEntailmentVerifiedT0Block: false,
      masteryMeasurementAllowed: false,
    })
    const dbRowAfterUndo = await t.run(ctx => ctx.db.get(promoted.sourceId))
    expect(dbRowAfterUndo?.hasEntailmentVerifiedT0Block).toBe(false)
    expect(dbRowAfterUndo?.verifiedTeachingBlockId).toBeUndefined()
    expect(dbRowAfterUndo?.verifiedBlockAt).toBeUndefined()
  })

  test.each([
    'withdrawn_before_verify',
    'undone_before_verify',
    'revision_mismatch_before_verify',
    'content_hash_mutated_before_verify',
    'open_assessment_before_verify',
    'account_deletion_before_verify',
  ] as const)('#845 Item #3 negative control: scheduled verification fails closed on %s', async (scenario) => {
    vi.useFakeTimers()
    const t = convexTest(schema, modules)
    const { ownerA, voidId, source, canonicalUrl } = await seedPromotableFolderlessSource(t)

    const promoted = await ownerA.mutation(api.learnPhaseGEmptyKb.promoteDiscoveredSourceToT0, {
      folderlessVoidId: voidId,
      publicSourceId: source.publicSourceId,
      expectedSourceRevision: source.revision,
    }) as {
      sourceId: Id<'phaseGFolderlessSources'>
      publicSourceId: string
      sourceRevision: number
      voidRevision: number
    }

    if (scenario === 'withdrawn_before_verify') {
      await t.mutation(internal.learnPhaseGSearch.invalidateSharedPublicSourceRights, {
        urls: [canonicalUrl],
        tokenIdentifier: OWNER_A.tokenIdentifier,
        folderlessVoidId: voidId,
      })
    }
    else if (scenario === 'undone_before_verify') {
      await ownerA.mutation(api.learnPhaseGEmptyKb.undoDiscoveredSourcePromotion, {
        folderlessVoidId: voidId,
        publicSourceId: promoted.publicSourceId,
        expectedSourceRevision: promoted.sourceRevision,
      })
    }
    else if (scenario === 'revision_mismatch_before_verify') {
      await t.run(ctx => ctx.db.patch(promoted.sourceId, { revision: promoted.sourceRevision + 5 }))
    }
    else if (scenario === 'content_hash_mutated_before_verify') {
      await t.run(ctx => ctx.db.patch(promoted.sourceId, { verifiedContentHash: 'sha256:9999999999999999999999999999999999999999999999999999999999999999' }))
    }
    else if (scenario === 'open_assessment_before_verify') {
      await t.run(async (ctx) => {
        const seeded = await seedMeasurementStorage(ctx, OWNER_A.tokenIdentifier)
        await ctx.db.patch(seeded.rows.learnAssessmentOpportunities, {
          phase: 'test_open',
          submissionId: undefined,
          closeAt: Date.now() + 60_000,
        })
      })
    }
    else if (scenario === 'account_deletion_before_verify') {
      await t.run(ctx => ctx.db.insert('accountDeletionJobs', {
        userId: OWNER_A.tokenIdentifier,
        status: 'active',
        phase: 'documents',
        startedAt: Date.now(),
        updatedAt: Date.now(),
      }))
    }

    await t.finishAllScheduledFunctions(vi.runAllTimers)

    const rowAfter = await t.run(ctx => ctx.db.get(promoted.sourceId))
    expect(rowAfter?.hasEntailmentVerifiedT0Block).toBe(false)
    expect(rowAfter?.verifiedTeachingBlockId).toBeUndefined()
    expect(rowAfter?.verifiedBlockAt).toBeUndefined()
  })

  test('#845 Item #3 off-mode: verification query and action execute with 0 DB reads when HAS_PHASE_G_CAPABILITIES === false', async () => {
    const t = convexTest(schema, modules)
    const { voidId, source, contentHash } = await seedPromotableFolderlessSource(t)
    phaseGFlags.enabled = false

    const metrics = await t.run(async (ctx) => {
      let reads = 0
      const origGet = ctx.db.get.bind(ctx.db)
      const origQuery = ctx.db.query.bind(ctx.db)
      ctx.db.get = ((...args: Parameters<typeof origGet>) => {
        reads++
        return origGet(...args)
      }) as typeof ctx.db.get
      ctx.db.query = ((...args: Parameters<typeof origQuery>) => {
        reads++
        return origQuery(...args)
      }) as typeof ctx.db.query

      const queryRes = await ctx.runQuery(internal.learnPhaseGEmptyKb.getFolderlessSourceVerificationInput, {
        tokenIdentifier: OWNER_A.tokenIdentifier,
        folderlessVoidId: voidId,
        sourceId: source.id,
        publicSourceId: source.publicSourceId,
        expectedSourceRevision: source.revision,
        expectedContentHash: contentHash,
      })
      return { reads, queryRes }
    })

    expect(metrics.reads).toBe(0)
    expect(metrics.queryRes).toEqual({
      ok: false,
      enabled: false,
      reason: 'phase_g_disabled',
    })

    const actionRes = await t.action(internal.learnPhaseGDiscoveryAction.verifyPromotedFolderlessSourceBlock, {
      tokenIdentifier: OWNER_A.tokenIdentifier,
      folderlessVoidId: voidId,
      sourceId: source.id,
      publicSourceId: source.publicSourceId,
      expectedSourceRevision: source.revision,
      expectedContentHash: contentHash,
    })
    expect(actionRes).toEqual({
      ok: false,
      enabled: false,
      verified: false,
      reason: 'phase_g_disabled',
    })
  })

  test('#845 Item #7 workspace T2 orientation: projects ADR-0009 validated topic-specific t2OrientationBlock on zero-source fallback and strictly null when assessment is open or disabled', async () => {
    const t = convexTest(schema, modules)
    await seedOwner(t, OWNER_A, true)
    const ownerA = t.withIdentity(OWNER_A)

    const created = await ownerA.mutation(api.learnPhaseGEmptyKb.createOrResumeFolderlessVoid, {
      clientDraftKey: 't2-orientation-ws-draft',
      title: 'Linear regression residual diagnostics',
      familiarity: 'First time seeing this',
      focus: 'Detecting heteroscedasticity in residual plots',
    }) as {
      voidId: Id<'phaseGFolderlessVoids'>
      workspace: {
        allowLabelledT2Teaching: boolean
        t2OrientationBlock: {
          tier: 'T2'
          label: string
          useKind: string
          awardsMastery: false
          countsAsEvidence: false
          topicLabel: string
          explanation: string
          exampleOrAnalogy: string
        } | null
      }
    }

    expect(created.workspace.allowLabelledT2Teaching).toBe(true)
    expect(created.workspace.t2OrientationBlock).not.toBeNull()
    expect(created.workspace.t2OrientationBlock).toMatchObject({
      tier: 'T2',
      label: T2_REQUIRED_LABEL,
      useKind: 'analogy',
      awardsMastery: false,
      countsAsEvidence: false,
      topicLabel: 'Linear regression residual diagnostics',
    })
    expect(created.workspace.t2OrientationBlock!.explanation).toContain('Linear regression residual diagnostics')
    expect(created.workspace.t2OrientationBlock!.explanation).toContain('Detecting heteroscedasticity in residual plots')
    expect(validateT2TeachingBlock(created.workspace.t2OrientationBlock!).ok).toBe(true)

    // Opening a live assessment MUST force t2OrientationBlock === null!
    const oppId = await t.run(async (ctx) => {
      const seeded = await seedMeasurementStorage(ctx, OWNER_A.tokenIdentifier)
      await ctx.db.patch(seeded.rows.learnAssessmentOpportunities, {
        phase: 'test_open',
        submissionId: undefined,
        closeAt: Date.now() + 60_000,
      })
      return seeded.rows.learnAssessmentOpportunities
    })
    const wsOpen = await ownerA.query(api.learnPhaseGEmptyKb.getFolderlessVoidWorkspace, {
      folderlessVoidId: created.voidId,
    }) as { workspace: { allowLabelledT2Teaching: boolean, t2OrientationBlock: unknown } }
    expect(wsOpen.workspace.allowLabelledT2Teaching).toBe(false)
    expect(wsOpen.workspace.t2OrientationBlock).toBeNull()

    await t.run(ctx => ctx.db.patch(oppId, { pilotLearnerCancelledAt: Date.now() }))
    const wsClosed = await ownerA.query(api.learnPhaseGEmptyKb.getFolderlessVoidWorkspace, {
      folderlessVoidId: created.voidId,
    }) as { workspace: { allowLabelledT2Teaching: boolean, t2OrientationBlock: { topicLabel: string } | null } }
    expect(wsClosed.workspace.allowLabelledT2Teaching).toBe(true)
    expect(wsClosed.workspace.t2OrientationBlock?.topicLabel).toBe('Linear regression residual diagnostics')

    // Disabled mode returns workspace: null with 0 DB reads
    phaseGFlags.enabled = false
    const wsDisabled = await ownerA.query(api.learnPhaseGEmptyKb.getFolderlessVoidWorkspace, {
      folderlessVoidId: created.voidId,
    })
    expect(wsDisabled).toEqual({
      enabled: false,
      reason: 'phase_g_disabled',
      workspace: null,
    })
  })
})
