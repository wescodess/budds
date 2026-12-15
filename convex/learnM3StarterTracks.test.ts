// @vitest-environment node
/// <reference types="vite/client" />
import { convexTest } from 'convex-test'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { LEARN_PHASE_G_STORAGE_VERSION } from '../shared/learn-phase-g-capabilities'
import {
  FLAGSHIP_STARTER_TRACKS,
  scanStarterTrackStandard20,
} from '../shared/learn-m3-starter-tracks'
import { api } from './_generated/api'
import {
  sourceRepresentationRightsKey,
  sourceRightsKey,
  withdrawObservedPublicAccess,
} from './lib/learnPhaseGSourceAuthority'
import schema from './schema'

const modules = import.meta.glob(['./**/*.ts', '!./**/*.test.ts'])
const BASE_TIME = Date.UTC(2026, 11, 15, 10, 0, 0)

function buildProhibitedSharedSourceRow(canonicalKey: string, now: number) {
  return {
    storageVersion: LEARN_PHASE_G_STORAGE_VERSION,
    canonicalUrl: canonicalKey,
    normalizedPathKey: 'authority',
    publicLocator: '',
    title: '',
    attribution: '',
    rightsStatus: 'prohibited' as const,
    rightsProvenance: 'robots_denied' as const,
    rightsWithdrawnAt: now,
    rightsRevision: 1,
    observationVersion: 1,
    contentHash: '',
    contentType: 'text/html' as const,
    verifiedExcerpt: '',
    topicTokens: [],
    searchText: '',
    verifiedAt: now,
    expiresAt: Number.MAX_SAFE_INTEGER,
  }
}

describe('learnM3StarterTracks.getPublicStarterTrackWithdrawals', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  test('returns empty withdrawnCanonicalUrls in a clean state with exact allowlisted keys and zero user or #20 data', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(BASE_TIME)
    const t = convexTest(schema, modules)

    // Seed unrelated private user data to confirm zero user-private leakage.
    await t.run(async (ctx) => {
      await ctx.db.insert('users', {
        tokenIdentifier: 'https://auth.example.com|private-learner',
        name: 'Private Learner',
        email: 'private@example.edu',
      })
    })

    const result = await t.query(api.learnM3StarterTracks.getPublicStarterTrackWithdrawals, {})

    expect(Object.keys(result).sort()).toEqual(['checkedAt', 'withdrawnCanonicalUrls'])
    expect(result).toEqual({
      withdrawnCanonicalUrls: [],
      checkedAt: BASE_TIME,
    })
    expect(scanStarterTrackStandard20(result)).toEqual({ ok: true, violations: [] })
    expect(JSON.stringify(result)).not.toContain('private-learner')
    expect(JSON.stringify(result)).not.toContain('private@example.edu')
  })

  test('detects path-level prohibited canonical authority rows immediately', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(BASE_TIME)
    const t = convexTest(schema, modules)

    const csTrack = FLAGSHIP_STARTER_TRACKS.find(track => track.slug === 'cs-foundations')!
    const targetUrl = csTrack.sources[0]!.canonicalUrl
    const pathKey = await sourceRightsKey(targetUrl)
    expect(pathKey).toBeTruthy()

    await t.run(async (ctx) => {
      await ctx.db.insert('phaseGSharedPublicSources', buildProhibitedSharedSourceRow(pathKey!, BASE_TIME))
    })

    const result = await t.query(api.learnM3StarterTracks.getPublicStarterTrackWithdrawals, {})
    expect(result).toEqual({
      withdrawnCanonicalUrls: [targetUrl],
      checkedAt: BASE_TIME,
    })
    expect(Object.keys(result).sort()).toEqual(['checkedAt', 'withdrawnCanonicalUrls'])
  })

  test('detects representation-level prohibited canonical authority rows immediately', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(BASE_TIME)
    const t = convexTest(schema, modules)

    const linearTrack = FLAGSHIP_STARTER_TRACKS.find(track => track.slug === 'linear-algebra')!
    const targetUrl = linearTrack.sources[0]!.canonicalUrl
    const reprKey = await sourceRepresentationRightsKey(targetUrl)
    expect(reprKey).toBeTruthy()

    await t.run(async (ctx) => {
      await ctx.db.insert('phaseGSharedPublicSources', buildProhibitedSharedSourceRow(reprKey!, BASE_TIME))
    })

    const result = await t.query(api.learnM3StarterTracks.getPublicStarterTrackWithdrawals, {})
    expect(result).toEqual({
      withdrawnCanonicalUrls: [targetUrl],
      checkedAt: BASE_TIME,
    })
  })

  test('reflects live withdrawObservedPublicAccess tombstones deterministically and ignores unrelated withdrawn URLs', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(BASE_TIME)
    const t = convexTest(schema, modules)

    const statsTrack = FLAGSHIP_STARTER_TRACKS.find(track => track.slug === 'introductory-statistics')!
    const sqlTrack = FLAGSHIP_STARTER_TRACKS.find(track => track.slug === 'sql-data-modeling')!
    const statsUrl = statsTrack.sources[0]!.canonicalUrl
    const sqlUrl = sqlTrack.sources[0]!.canonicalUrl

    await t.run(async (ctx) => {
      await withdrawObservedPublicAccess(ctx, {
        urls: [statsUrl, sqlUrl, 'https://unrelated-external-site.example.org/notes'],
        reason: 'robots_denied',
        now: BASE_TIME,
      })
    })

    const result = await t.query(api.learnM3StarterTracks.getPublicStarterTrackWithdrawals, {})
    expect(result.withdrawnCanonicalUrls).toEqual([statsUrl, sqlUrl].sort())
    expect(result.withdrawnCanonicalUrls).not.toContain('https://unrelated-external-site.example.org/notes')
    expect(result.checkedAt).toBe(BASE_TIME)
    expect(scanStarterTrackStandard20(result)).toEqual({ ok: true, violations: [] })
  })
})
