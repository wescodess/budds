import {
  HAS_PHASE_E_CAPABILITIES,
  LEARN_PHASE_E_CAPABILITIES,
  LEARN_V2_ASSESSMENT_V2_VERSION,
  LEARN_V2_MASTERY_LADDER_THRESHOLD_VERSION,
  LEARN_V2_MASTERY_LADDER_TRANSITION_VERSION,
} from '../../shared/learn-phase-e-capabilities'
import {
  LEARN_V2_ASSESSMENT_VERSION,
  LEARN_V2_BLUEPRINT_GENERATOR_V2_VERSION,
  type LearnV2BlueprintAssessmentContractVersion,
} from '../../shared/learn-v2-blueprint'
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

/**
 * Resolves the authoritative assessment contract version of an existing Blueprint map
 * from its own persisted issuance provenance and stored objectives, falling back to
 * `prospectiveVersion` only for brand-new empty draft maps.
 *
 * Guarantees that:
 * - Historical v1 maps generated while Phase E was off remain v1 and are accepted cleanly
 *   even after Phase E enablement.
 * - Prospective v2 maps pinned at issuance (via `LEARN_V2_BLUEPRINT_GENERATOR_V2_VERSION`
 *   or any stored v2 objective contract) remain strictly v2 so downgraded v1 rubrics or
 *   malformed v2 criteria are rejected.
 */
export function resolveStoredBlueprintMapContractVersion(
  blueprint: { generatorVersion?: string },
  existingObjectives: readonly { assessmentContract?: unknown }[],
  prospectiveVersion: LearnV2BlueprintAssessmentContractVersion,
): LearnV2BlueprintAssessmentContractVersion {
  if (blueprint.generatorVersion === LEARN_V2_BLUEPRINT_GENERATOR_V2_VERSION) {
    return LEARN_V2_ASSESSMENT_V2_VERSION
  }
  if (existingObjectives.length > 0) {
    const hasV2Objective = existingObjectives.some(
      objective =>
        typeof objective.assessmentContract === 'object'
        && objective.assessmentContract !== null
        && 'version' in objective.assessmentContract
        && (objective.assessmentContract as { version?: unknown }).version === LEARN_V2_ASSESSMENT_V2_VERSION,
    )
    return hasV2Objective ? LEARN_V2_ASSESSMENT_V2_VERSION : LEARN_V2_ASSESSMENT_VERSION
  }
  return prospectiveVersion
}
