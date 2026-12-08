import {
  learnTeachingEpochSchema,
  learnTeachingPriorEpochRefSchema,
  type LearnTeachingEpoch,
  type LearnTeachingEpochInput,
  type LearnTeachingEpochRef,
} from './learnV2TeachingEpochContract'

type LearnTeachingAdmissionControls = Readonly<{
  phaseDAdmission?: boolean
  phaseDCanvasAdmission?: boolean
  phaseEAdmission?: boolean
}>

export const LEARN_TEACHING_ADMISSION_CONTROLS: LearnTeachingAdmissionControls = Object.freeze({
  phaseDAdmission: false,
  phaseDCanvasAdmission: false,
  phaseEAdmission: false,
})

function freezePriorApprovedEpochRefs(
  refs: readonly LearnTeachingEpochRef[],
): readonly LearnTeachingEpochRef[] {
  return Object.freeze(refs.map(ref => learnTeachingPriorEpochRefSchema.parse(ref)))
}

export function buildLearnTeachingEpochRegistry(
  approvedEpochs: readonly LearnTeachingEpochInput[],
  priorApprovedRefs: readonly LearnTeachingEpochRef[] = [],
) {
  const epochsById = new Map<string, LearnTeachingEpoch>()
  for (const approvedEpoch of approvedEpochs) {
    // Enforces schema completeness, deep freeze, and canonical snapshot digest.
    const epoch = learnTeachingEpochSchema.parse(approvedEpoch)
    if (epochsById.has(epoch.epochId)) throw new Error(`Duplicate teaching epoch ID: ${epoch.epochId}`)
    epochsById.set(epoch.epochId, epoch)
  }

  const seenPriorIds = new Set<string>()
  for (const priorApprovedRef of priorApprovedRefs) {
    const priorRef = learnTeachingPriorEpochRefSchema.parse(priorApprovedRef)
    if (seenPriorIds.has(priorRef.epochId)) {
      throw new Error(`Duplicate prior teaching epoch ID: ${priorRef.epochId}`)
    }
    seenPriorIds.add(priorRef.epochId)
    const current = epochsById.get(priorRef.epochId)
    if (!current || current.digest !== priorRef.digest) {
      throw new Error(`Previously approved teaching epoch changed or removed: ${priorRef.epochId}`)
    }
  }

  return Object.freeze({
    size: epochsById.size,
    lookup(epochId: string, digest: string): LearnTeachingEpoch | null {
      const epoch = epochsById.get(epochId)
      return epoch && epoch.digest === digest ? epoch : null
    },
  })
}

// Owner-approved epochs may be added only through a code release.
export const APPROVED_LEARN_TEACHING_EPOCHS: readonly LearnTeachingEpoch[] = Object.freeze([])
// Append-only ledger of previously approved { epochId, digest } pairs enforced at registry build time.
export const PRIOR_APPROVED_LEARN_TEACHING_EPOCH_REFS: readonly LearnTeachingEpochRef[] = freezePriorApprovedEpochRefs([])
export const FROZEN_LEARN_TEACHING_EPOCH_REGISTRY = buildLearnTeachingEpochRegistry(
  APPROVED_LEARN_TEACHING_EPOCHS,
  PRIOR_APPROVED_LEARN_TEACHING_EPOCH_REFS,
)
export const getFrozenLearnTeachingEpoch = FROZEN_LEARN_TEACHING_EPOCH_REGISTRY.lookup
