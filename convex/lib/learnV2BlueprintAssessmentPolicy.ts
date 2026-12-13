import {
  HAS_PHASE_E_CAPABILITIES,
  LEARN_PHASE_E_CAPABILITIES,
  LEARN_V2_ASSESSMENT_V2_VERSION,
  LEARN_V2_MASTERY_LADDER_THRESHOLD_VERSION,
  LEARN_V2_MASTERY_LADDER_TRANSITION_VERSION,
} from '../../shared/learn-phase-e-capabilities'
import { LEARN_V2_ASSESSMENT_VERSION, type LearnV2BlueprintAssessmentContractVersion } from '../../shared/learn-v2-blueprint'
import { getFrozenLearnTeachingEpoch } from './learnV2TeachingEpochRegistry'
import { agreeingTeachingRef } from './learnV2TeachingExecution'

/**
 * Resolves the required prospective Blueprint assessment contract version for
 * the given teaching execution references.
 * Short-circuits to `'learn-v2.assessment.v1'` with zero DB reads when Phase E
 * capabilities are off, preserving historical v1 and default-off parity.
 */
export function resolveProspectiveBlueprintAssessmentContractVersion(
  rawRefs: readonly unknown[],
): LearnV2BlueprintAssessmentContractVersion {
  if (!HAS_PHASE_E_CAPABILITIES || !LEARN_PHASE_E_CAPABILITIES.masteryLadder) {
    return LEARN_V2_ASSESSMENT_VERSION
  }
  const agreed = agreeingTeachingRef(rawRefs)
  if (agreed.kind !== 'present') return LEARN_V2_ASSESSMENT_VERSION
  const epoch = getFrozenLearnTeachingEpoch(agreed.ref.epochId, agreed.ref.digest)
  if (
    !epoch
    || epoch.arm !== 'treatment'
    || !epoch.phaseEPolicies
    || epoch.phaseEPolicies.masteryLadderTransition !== LEARN_V2_MASTERY_LADDER_TRANSITION_VERSION
    || epoch.phaseEPolicies.masteryLadderThreshold !== LEARN_V2_MASTERY_LADDER_THRESHOLD_VERSION
    || epoch.phaseEPolicies.assessment !== LEARN_V2_ASSESSMENT_V2_VERSION
  ) {
    return LEARN_V2_ASSESSMENT_VERSION
  }
  return LEARN_V2_ASSESSMENT_V2_VERSION
}
