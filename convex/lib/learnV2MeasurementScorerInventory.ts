import {
  createLearnScorerRegistry,
  sealLearnScorerConfiguration,
  type BoundLearnScorerConfiguration,
  type LearnScorerConfigurationDefinition,
} from './learnV2ScorerConfig'
import type { LearnScorerBinding } from '../../shared/learn-v2-measurement'
import { scorerCanonicalJson } from '../../server/utils/learn-v2-mastery-scorer'

export const M1_CLOSED_BETA_SCORER_EPOCH = 'learn-v2.m1-closed-beta.scorer.v1' as const
export const M1_CLOSED_BETA_BASELINE_SCORER_CONFIGURATION_ID = 'learn-v2.m1-closed-beta.openai-gpt-4o-mini.v1' as const
export const M1_CLOSED_BETA_BASELINE_SCORER_DIGEST = 'sha256:69d7fec920b7379ca751666bfbb9a5cd4911871dc89a5cb861f60cebfabeec4b' as const

// Closed M1 beta proprietary baseline scorer configuration (#817 / #362).
// Admits only the reviewed proprietary fallback scorer (openai/gpt-4o-mini) while
// R5 dual-family open-weight certification remains off; arbitrary or unreviewed
// models continue to fail closed.
const M1_CLOSED_BETA_BASELINE_SCORER_DEFINITION: LearnScorerConfigurationDefinition = {
  configurationId: M1_CLOSED_BETA_BASELINE_SCORER_CONFIGURATION_ID,
  configurationVersion: '1.0.0',
  kind: 'legacy_baseline',
  requestedModel: 'openai/gpt-4o-mini',
  endpoint: null,
  identity: {
    mappingVersion: 'learn-v2.scorer-identity.m1-closed-beta.v1',
    canonicalModel: 'openai/gpt-4o-mini-2024-07-18',
    family: 'openai-gpt-4o-mini',
    snapshotAssurance: 'documented_snapshot',
    verifiedReturnedModels: [
      'openai/gpt-4o-mini-2024-07-18',
      'gpt-4o-mini-2024-07-18',
    ],
  },
}

// Reviewed closed M1 baseline scorer inventory. Runtime defaults cannot add entries.
export async function getLearnMeasurementScorer(binding?: Extract<LearnScorerBinding, { kind: 'model' }>) {
  const sealed = await sealLearnScorerConfiguration(M1_CLOSED_BETA_BASELINE_SCORER_DEFINITION)
  const registry = await createLearnScorerRegistry({
    epoch: M1_CLOSED_BETA_SCORER_EPOCH,
    configurations: [
      {
        definition: M1_CLOSED_BETA_BASELINE_SCORER_DEFINITION,
        expectedDigest: M1_CLOSED_BETA_BASELINE_SCORER_DIGEST,
      },
    ],
    legacyAllowlist: [M1_CLOSED_BETA_BASELINE_SCORER_CONFIGURATION_ID],
    prospectiveConfigurationId: null,
  })
  const saved: BoundLearnScorerConfiguration | null = !binding
    ? sealed
    : scorerCanonicalJson(sealed.binding) === scorerCanonicalJson(binding)
      ? sealed
      : null
  return { registry, saved }
}
