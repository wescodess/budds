import type { LearnTeachingEpoch } from './learnV2TeachingEpochContract'

type LearnTeachingAdmissionControls = Readonly<{
  phaseDAdmission?: boolean
  phaseDCanvasAdmission?: boolean
}>

export const LEARN_TEACHING_ADMISSION_CONTROLS: LearnTeachingAdmissionControls = Object.freeze({
  phaseDAdmission: false,
  phaseDCanvasAdmission: false,
})

// Owner-approved epochs may be added only through a code release.
const approvedEpochs: readonly LearnTeachingEpoch[] = Object.freeze([])

export function getFrozenLearnTeachingEpoch(epochId: string, digest: string): LearnTeachingEpoch | null {
  return approvedEpochs.find(epoch => epoch.epochId === epochId && epoch.digest === digest) ?? null
}
