import type { Backend } from '../../convex-test-adapter'
import type { Input } from '../../model'
import { learner, missingId, ordinarySpace, ordinaryUser, userId } from './fixtures'

const marker = missingId('learnPilotFolderTombstones')
const proof = missingId('learnSeparationProofs')

async function empty() {
  return {}
}

async function noMarkerBatch(t: Backend): Promise<Input> {
  await ordinaryUser(t)
  return { args: { markerId: marker, userId } }
}

async function noMarkerFrontier(t: Backend): Promise<Input> {
  await ordinaryUser(t)
  return { args: { markerId: marker, walkId: 'ordinary-walk' } }
}

async function noMarkerInventory(t: Backend): Promise<Input> {
  await ordinaryUser(t)
  return { args: { markerId: marker, tableIndex: 0, cursor: null } }
}

async function capabilityOffCreate(t: Backend): Promise<Input> {
  await ordinaryUser(t)
  return { args: { tokenIdentifier: userId, idempotencyKey: 'ordinary-pilot-key' } }
}

async function ordinaryManifest(t: Backend): Promise<Input> {
  const { learningVoidId } = await ordinarySpace(t)
  return { args: { learningVoidId } }
}

async function missingProof(t: Backend): Promise<Input> {
  await ordinaryUser(t)
  return { args: { proofId: proof } }
}

async function missingMarkerWithdrawal(t: Backend): Promise<Input> {
  await ordinaryUser(t)
  return { args: { markerId: marker } }
}

async function missingLessonSession(t: Backend): Promise<Input> {
  await ordinaryUser(t)
  return { args: { tokenIdentifier: userId, studySessionId: missingId('studySessions'), expectedSessionRevision: 1 } }
}

async function missingCleanup(t: Backend): Promise<Input> {
  await ordinaryUser(t)
  return { args: { id: missingId('pendingCleanup') } }
}

export const pilotOnlySetup = {
  async 'pilot-action-target-ordinary-folder'(t) {
    const { folderId } = await ordinarySpace(t)
    return { args: { targets: [{ table: 'folders', id: folderId }], ownerId: userId, internalCall: true } }
  },
  async 'pilot-route-target-ordinary-folder'(t) {
    const { folderId } = await ordinarySpace(t)
    return { identity: learner, args: { references: [], targets: [{ table: 'folders', id: folderId }] } }
  },
  async 'pilot-space-read-off'(t) {
    const { learningVoidId } = await ordinarySpace(t)
    return { identity: learner, args: { learningVoidId } }
  },
  'pilot-space-create-off': capabilityOffCreate,
  'scheduled-pilot-space-create-off': capabilityOffCreate,
  'pilot-manifest-ordinary-void': ordinaryManifest,
  'scheduled-pilot-manifest-ordinary-void': ordinaryManifest,
  'pilot-withdraw-missing-proof': missingProof,
  'scheduled-pilot-withdraw-missing-proof': missingProof,
  'pilot-close-checks-missing-marker': missingMarkerWithdrawal,
  'scheduled-pilot-close-checks-missing-marker': missingMarkerWithdrawal,
  'pilot-resume-withdrawals-idle': empty,
  'scheduled-pilot-resume-withdrawals-idle': empty,
  'cron-pilot-resume-withdrawals-idle': empty,
  'pilot-clear-frontier-missing-marker': noMarkerFrontier,
  'scheduled-pilot-clear-frontier-missing-marker': noMarkerFrontier,
  'pilot-inventory-page-missing-marker': noMarkerInventory,
  'scheduled-pilot-inventory-page-missing-marker': noMarkerInventory,
  'pilot-retirement-batch-missing-marker': noMarkerBatch,
  'scheduled-pilot-retirement-batch-missing-marker': noMarkerBatch,
  'pilot-retirement-resume-idle': empty,
  'scheduled-pilot-retirement-resume-idle': empty,
  'cron-pilot-retirement-resume-idle': empty,
  async 'pilot-delete-void-ordinary'(t) {
    const { learningVoidId } = await ordinarySpace(t)
    return { identity: learner, args: { learningVoidId } }
  },
  async 'pilot-file-chat-off'(t) {
    const { folderId, documentId } = await ordinarySpace(t)
    return { identity: learner, args: { fileIds: [documentId], folderId, idempotencyKey: 'ordinary-file-chat-0001',
      unboundHistory: false, delivery: false } }
  },
  'pilot-lesson-missing-session': missingLessonSession,
  'scheduled-pilot-lesson-missing-session': missingLessonSession,
  'pilot-cleanup-missing-row': missingCleanup,
  'scheduled-pilot-cleanup-missing-row': missingCleanup,
} satisfies Record<string, (t: Backend) => Promise<Input>>
