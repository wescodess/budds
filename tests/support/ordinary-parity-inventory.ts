import { isDeepStrictEqual } from 'node:util'
import registrations from '../fixtures/learn-v2-pilot-cost/ordinary-registrations.json'
import httpRoutes from '../fixtures/learn-v2-pilot-cost/ordinary-http-routes.json'
import registrationGoldens from '../fixtures/learn-v2-pilot-cost/dev-24532072-registrations.json'
import requestGoldens from '../fixtures/learn-v2-pilot-cost/dev-24532072-requests.json'
import workerGoldens from '../fixtures/learn-v2-pilot-cost/dev-24532072.json'
import internalGoldens from '../fixtures/learn-v2-pilot-cost/dev-640baa23-internal.json'
import effectGoldens from '../fixtures/learn-v2-pilot-cost/dev-640baa23-effects.json'
import mountedGoldens from '../fixtures/learn-v2-pilot-cost/dev-640baa23-mounted.json'
import mountedRoutes from '../fixtures/learn-v2-pilot-cost/ordinary-mounted-routes.json'
import lessonReadGoldens from '../fixtures/learn-v2-pilot-cost/dev-640baa23-lesson-reads.json'
import { assertExecutedParityCases, type ParityEvidence } from './ordinary-parity-contract'

const workers = {
  'convex/courses.test.ts': {
    ordinaryCalendarCourseSync: ['courses:getCalendarSyncPage'],
  },
  'convex/learnV2PilotWorkerParity.test.ts': {
    ordinaryStaleAudioReconciliation: ['audioOverviewJobs:reconcileStale'],
    ordinaryStaleAudioBatch: ['audioOverviewJobs:reconcileStale'],
    ordinaryAssignmentWork: ['learnV2MeasurementDueWork:applyDelayedCheckWork'],
    ordinaryPurgesOff: ['learnV2Retention:purgeResponseCopies', 'learnV2Retention:purgeSourceEvidence'],
    ordinaryPurgesOn: ['learnV2Retention:purgeResponseCopies', 'learnV2Retention:purgeSourceEvidence'],
  },
  'convex/learnV2MeasurementDueWork.test.ts': {
    ordinaryDueWorkSweep: ['learnV2MeasurementDueWork:sweepDelayedCheckEligibility'],
  },
  'convex/learnV2Plans.test.ts': {
    initialSessionGenerationWorkflow: ['learnV2SessionContent:executeSessionContentGeneration'],
    initialSessionSecondLease: ['learnV2SessionContent:leaseSessionContentGeneration'],
  },
  'convex/learnV2SessionContent.test.ts': {
    sessionContentRecovery: ['learnV2SessionContent:recoverExpiredSessionContentJobs'],
  },
} satisfies Record<string, Partial<Record<keyof typeof workerGoldens, readonly string[]>>>

export const workerParityRegistrations = [...new Set(Object.values(workers).flatMap(cases => Object.values(cases).flat()))]
const workerCaseIds = Object.values(workers).flatMap(cases => Object.keys(cases)) as Array<keyof typeof workerGoldens>
const registeredCaseIds = Object.entries(registrations).flatMap(([module, names]) => names.map(name => `convex:${module}:${name}`))
const additionalCaseIds = Object.keys(internalGoldens).map(id => `convex-extra:${id}`)
const requestCaseIds = [...new Set([...Object.values(httpRoutes).flat(), ...Object.keys(requestGoldens.requests)])].map(id => `http:${id}`)
const courseCaseIds = Object.keys(registrationGoldens.nextSectionResponses).map(id => `convex-next-section:${id}`)
const mountedCaseIds = [...new Set([...Object.values(mountedRoutes.nitro).flat(), ...Object.values(mountedRoutes.convex).flat()])]
  .map(id => `mounted:${id}`)
const effectCases = (prefix: string) => Object.keys(effectGoldens).filter(id => id.startsWith(prefix)).map(id => `effects:${id}`)
const idlePilotWorkerSuite = 'convex/learnV2PilotWorkerParity.test.ts'

export const ordinaryRegistrationSuite = 'server/api/pilot-ordinary-registrations.test.ts'
export const ordinaryParitySuites = new Map<string, readonly string[]>([
  [ordinaryRegistrationSuite, [...registeredCaseIds, ...additionalCaseIds, ...courseCaseIds, ...effectCases('convex'),
    ...Object.keys(lessonReadGoldens).map(id => `lesson-off:${id}`)]],
  ['server/api/disclosure-off-parity.test.ts', [...requestCaseIds, ...effectCases('http')]],
  ['server/api/ordinary-mounted-parity.test.ts', [...mountedCaseIds, ...effectCases('mounted')]],
  ...Object.entries(workers).map(([file, cases]) => {
    const ids = Object.keys(cases)
    const required = ids.map(id => `worker:${id}`)
    for (const id of ids) if (Object.hasOwn(effectGoldens, `worker:${id}`)) required.push(`effects:worker:${id}`)
    if (file === 'convex/learnV2Plans.test.ts') required.push('effects:acceptPlanPreview', 'effects:initialSessionGenerationWorkflow')
    if (file === idlePilotWorkerSuite) required.push(...ids.map(id => `worker-idle:${id}`))
    return [file, required] as const
  }),
])

export const pinnedParityObservations = Object.fromEntries([
  ...Object.entries(registrationGoldens.endpoints).map(([id, value]) => [`convex:${id}`, value]),
  ...Object.entries(internalGoldens).map(([id, value]) => [`convex-extra:${id}`, value]),
  ...Object.entries(effectGoldens).map(([id, value]) => [`effects:${id}`, value]),
  ...Object.entries(mountedGoldens).map(([id, value]) => [`mounted:${id}`, value]),
  ...Object.entries(lessonReadGoldens).map(([id, value]) => [`lesson-off:${id}`, value]),
  ...Object.entries(registrationGoldens.nextSectionResponses).map(([id, value]) => [`convex-next-section:${id}`, value]),
  ...Object.entries(requestGoldens.requests).map(([id, value]) => [`http:${id}`, value]),
  ...Object.keys(requestGoldens.requestResults).map(id => [`http:${id}`, true]),
  ...Object.entries(requestGoldens.idlePilotResponseSha256).map(([id, value]) => [`http-idle:${id}`, value]),
  ...workerCaseIds.map(id => [`worker:${id}`, workerGoldens[id]]),
])
export function verifyPinnedParityObservations(expected: ParityEvidence, observed: ParityEvidence) {
  assertExecutedParityCases(Object.keys(expected), Object.keys(observed))
  const mismatches = Object.entries(expected).flatMap(([id, golden]) => isDeepStrictEqual(golden, observed[id]) ? []
    : [`${id} expected ${JSON.stringify(golden)} but pinned dev measured ${JSON.stringify(observed[id])}`])
  if (mismatches.length) throw new Error(`Pinned dev parity fixtures differ:\n${mismatches.join('\n')}`)
}
