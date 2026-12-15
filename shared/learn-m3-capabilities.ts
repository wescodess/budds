/**
 * Module-load-pure Milestone M3 Harness capability flags, storage/policy
 * versions, and additive collection inventory. Zero runtime or environment
 * dependencies so ordinary Learn V2 / deletion / export / retirement paths
 * short-circuit with exact +0 off-mode parity.
 */

export const LEARN_M3_HARNESS_CAPABILITIES = Object.freeze({
  harnessPreferences: false,
  remoteMcp: false,
  byokVault: false,
} as const)

export type LearnM3HarnessCapabilityKey = keyof typeof LEARN_M3_HARNESS_CAPABILITIES

/**
 * Module-load-pure companion to `Object.values(LEARN_M3_HARNESS_CAPABILITIES).some(Boolean)`.
 * Locked by unit tests to match the capability map verbatim.
 */
export const HAS_M3_HARNESS_CAPABILITIES = false

export const LEARN_M3_HARNESS_STORAGE_VERSION = 'learn-v2.m3-harness-storage.v1' as const
export const LEARN_M3_HARNESS_POLICY_VERSION = 'learn-v2.m3-harness.v1' as const
export const LEARN_M3_HARNESS_CLEANUP_BATCH_SIZE = 8 as const

export function isLearnM3HarnessEnabled(): boolean {
  return HAS_M3_HARNESS_CAPABILITIES && LEARN_M3_HARNESS_CAPABILITIES.harnessPreferences
}

export function isLearnM3RemoteMcpEnabled(): boolean {
  return HAS_M3_HARNESS_CAPABILITIES && LEARN_M3_HARNESS_CAPABILITIES.remoteMcp
}

export function isLearnM3ByokVaultEnabled(): boolean {
  return HAS_M3_HARNESS_CAPABILITIES && LEARN_M3_HARNESS_CAPABILITIES.byokVault
}

/**
 * Module-load-pure Milestone M3 Starter Track enrollment capability flag.
 * Kept literal `false` by default so starter-track enrollment short-circuits
 * fail-closed with exact +0 DB reads/writes until explicitly enabled.
 */
export const LEARN_M3_STARTER_TRACK_CAPABILITIES = Object.freeze({
  starterTrackEnrollment: false,
} as const)

export type LearnM3StarterTrackCapabilityKey = keyof typeof LEARN_M3_STARTER_TRACK_CAPABILITIES

export const HAS_M3_STARTER_TRACK_CAPABILITIES = false

export const LEARN_M3_STARTER_TRACK_POLICY_VERSION = 'learn-v2.m3-starter-tracks.v1' as const

export function isLearnM3StarterTrackEnrollmentEnabled(): boolean {
  return HAS_M3_STARTER_TRACK_CAPABILITIES && LEARN_M3_STARTER_TRACK_CAPABILITIES.starterTrackEnrollment
}

/**
 * Child-first ordered user-owned additive M3 tables in `convex/schema.ts`
 * for bounded, resumable account deletion (gated strictly on `users.hasM3HarnessRecords`,
 * independent of capability flags).
 */
export const LEARN_M3_HARNESS_OWNER_COLLECTIONS = Object.freeze([
  'learnM3HarnessReceipts',
  'learnM3HarnessApprovals',
  'learnM3OAuthTokens',
  'learnM3OAuthGrants',
  'learnM3OAuthTransactions',
  'learnM3HarnessCredentials',
  'learnM3HarnessPreferences',
] as const)

export type LearnM3HarnessOwnerCollection = typeof LEARN_M3_HARNESS_OWNER_COLLECTIONS[number]

/**
 * Complete list of all 8 additive M3 tables in `convex/schema.ts`
 * (7 user-owned tables + global OAuth client registry).
 */
export const LEARN_M3_HARNESS_COLLECTIONS = Object.freeze([
  ...LEARN_M3_HARNESS_OWNER_COLLECTIONS,
  'learnM3OAuthClients',
] as const)

export type LearnM3HarnessCollection = typeof LEARN_M3_HARNESS_COLLECTIONS[number]

/**
 * M3 tables that MUST NEVER be exported by `convex/dataExport.ts`
 * (zero credentials, ciphertexts, nonces, OAuth tokens, PKCE verifiers,
 * approvals, receipts, or OAuth client registry rows in learner data exports).
 */
export const LEARN_M3_DATA_EXPORT_EXCLUDED_COLLECTIONS = LEARN_M3_HARNESS_COLLECTIONS

const m3OwnerCollectionSet = new Set<string>(LEARN_M3_HARNESS_OWNER_COLLECTIONS)
const m3CollectionSet = new Set<string>(LEARN_M3_HARNESS_COLLECTIONS)

export function isLearnM3HarnessOwnerCollection(value: string): value is LearnM3HarnessOwnerCollection {
  return m3OwnerCollectionSet.has(value)
}

export function isLearnM3HarnessCollection(value: string): value is LearnM3HarnessCollection {
  return m3CollectionSet.has(value)
}
