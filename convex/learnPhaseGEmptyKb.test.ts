/// <reference types="vite/client" />
import { convexTest } from 'convex-test'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { api, internal } from './_generated/api'
import type { Id } from './_generated/dataModel'
import schema from './schema'
import { drainPhaseGReservationsForAccountDeletion } from './learnPhaseGSearch'
import { seedMeasurementStorage } from '../tests/fixtures/learn-v2-measurement-storage'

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
      const tx = await ctx.meta.getTransactionMetrics()
      return {
        results: [r1, r2, r3, r4, r5, r6],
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

    const drained = await t.run(ctx => drainPhaseGReservationsForAccountDeletion(ctx, OWNER_A.tokenIdentifier, now + 100))
    expect(drained).toBe(2) // 1 source + 1 folderless Void
    const remaining = await t.run(async ctx => ({
      voids: await ctx.db.query('phaseGFolderlessVoids').collect(),
      sources: await ctx.db.query('phaseGFolderlessSources').collect(),
    }))
    expect(remaining).toEqual({ voids: [], sources: [] })
  })
})
