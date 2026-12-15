import { v } from 'convex/values'
import { FLAGSHIP_STARTER_TRACKS } from '../shared/learn-m3-starter-tracks'
import {
  readAuthority,
  readRepresentationAuthority,
} from './lib/learnPhaseGSourceAuthority'
import { query } from './lib/pilotSpaceFunctions'

const UNIQUE_STARTER_TRACK_CANONICAL_URLS: readonly string[] = Object.freeze(
  [...new Set(FLAGSHIP_STARTER_TRACKS.flatMap(track => track.sources.map(source => source.canonicalUrl)))].sort(),
)

/**
 * Strictly read-only public canonical withdrawal projection for the flagship
 * M3 starter track catalog rendered on `/university`.
 *
 * - Iterates ONLY over the bounded constant set of canonical OER source URLs
 *   declared in `FLAGSHIP_STARTER_TRACKS` (zero unbounded scans).
 * - Checks BOTH path-level (`readAuthority`) and representation-level
 *   (`readRepresentationAuthority`) canonical authority rows in
 *   `phaseGSharedPublicSources`, failing closed if either authority is missing
 *   or marked `denied`.
 * - Returns ZERO user-private fields, ZERO internal authority keys/digests,
 *   and ZERO Learn Standard #20 assessment/rubric fields.
 */
export const getPublicStarterTrackWithdrawals = query({
  args: {},
  returns: v.object({
    withdrawnCanonicalUrls: v.array(v.string()),
    checkedAt: v.number(),
  }),
  handler: async (ctx) => {
    const withdrawnCanonicalUrls: string[] = []
    for (const canonicalUrl of UNIQUE_STARTER_TRACK_CANONICAL_URLS) {
      const pathAuthority = await readAuthority(ctx, canonicalUrl)
      const reprAuthority = await readRepresentationAuthority(
        ctx,
        canonicalUrl,
        pathAuthority?.cache ?? null,
      )
      if (!pathAuthority || pathAuthority.denied || !reprAuthority || reprAuthority.denied) {
        withdrawnCanonicalUrls.push(canonicalUrl)
      }
    }
    withdrawnCanonicalUrls.sort()
    return {
      withdrawnCanonicalUrls,
      checkedAt: Date.now(),
    }
  },
})
