import { learnTeachingEpochSchema, type LearnTeachingEpoch } from './learnV2TeachingEpochContract'

type LearnTeachingAdmissionControls = Readonly<{
  phaseDAdmission?: boolean
  phaseDCanvasAdmission?: boolean
}>

export const LEARN_TEACHING_ADMISSION_CONTROLS: LearnTeachingAdmissionControls = Object.freeze({
  phaseDAdmission: false,
  phaseDCanvasAdmission: false,
})

export function buildLearnTeachingEpochRegistry(approvedEpochs: readonly LearnTeachingEpoch[]) {
  const epochsById = new Map<string, LearnTeachingEpoch>()
  for (const approvedEpoch of approvedEpochs) {
    const epoch = learnTeachingEpochSchema.parse(approvedEpoch)
    if (epochsById.has(epoch.epochId)) throw new Error(`Duplicate teaching epoch ID: ${epoch.epochId}`)
    epochsById.set(epoch.epochId, epoch)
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
export const FROZEN_LEARN_TEACHING_EPOCH_REGISTRY = buildLearnTeachingEpochRegistry([])
export const getFrozenLearnTeachingEpoch = FROZEN_LEARN_TEACHING_EPOCH_REGISTRY.lookup
