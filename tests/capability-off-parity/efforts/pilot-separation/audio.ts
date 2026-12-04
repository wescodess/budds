import { createHash, createHmac } from 'node:crypto'
import type { Id } from '../../../../convex/_generated/dataModel'
import { interjectionUtteranceVerificationId } from '../../../../shared/audio-overview-grounding'
import { AUDIO_OVERVIEW_PROFILE_CURRENT } from '../../../../shared/audio-overview-profile'
import type { Backend } from '../../convex-test-adapter'
import { CLOCK, environment, SITE } from '../../environment'
import type { Input } from '../../model'
import { learner, ordinarySpace, signedBetterAuthSession, userId } from './fixtures'

const CAPABILITY = 'a'.repeat(43)
const CAPABILITY_HASH = createHash('sha256').update(CAPABILITY).digest('base64url')
const HASH = 'a'.repeat(64)
const STALE_JOB_OFFSET = 2 * 60 * 60_000 + 1_000
const TERMINAL_JOB_OFFSET = 8 * 24 * 60 * 60_000

function deriveJobCapability(ownerId: string, idempotencyKey: string): string {
  const secret = environment.AUDIO_OVERVIEW_JOB_SECRET
  if (!secret) throw new Error('Missing pinned AUDIO_OVERVIEW_JOB_SECRET')
  return createHmac('sha256', secret)
    .update(`audio-overview-job:v1\n${ownerId}\n${idempotencyKey}`)
    .digest('base64url')
}

function workerOrchestrationToken(): string {
  const token = environment.AUDIO_OVERVIEW_WORKER_TOKEN
  if (!token) throw new Error('Missing pinned AUDIO_OVERVIEW_WORKER_TOKEN')
  return token
}

async function ordinaryAudioFixture(
  t: Backend,
  options: {
    ownerId?: string
    identity?: typeof learner
    jobStatus?: 'accepted' | 'running' | 'completed' | 'failed' | 'cancelled'
    jobStage?: 'accepted' | 'preparing' | 'synthesizing' | 'finalizing' | 'complete' | 'failed' | 'cancelled'
    taskStatus?: 'pending' | 'running' | 'completed' | 'failed' | 'cancelled'
    jobUpdatedAt?: number
    interjectionStatus?: 'reserved' | 'scripting' | 'rendering' | 'ready' | 'failed' | 'cancelled'
    interjectionClaimedAt?: number
    interjectionRenderAttemptedAt?: number
  } = {},
) {
  const ownerId = options.ownerId ?? userId
  const identity = options.identity ?? learner
  const { folderId, documentId } = await ordinarySpace(t, ownerId, identity)
  const profile = AUDIO_OVERVIEW_PROFILE_CURRENT
  const updatedAt = options.jobUpdatedAt ?? CLOCK
  const jobStatus = options.jobStatus ?? 'completed'
  const jobStage = options.jobStage ?? 'complete'
  const taskStatus = options.taskStatus ?? 'completed'

  return await t.run(async ctx => {
    await ctx.db.patch(documentId, { contentHash: HASH, sourceRevision: `sha256:${HASH}` })
    const audioFileId = await ctx.storage.store(new Blob(['ordinary audio'], { type: 'audio/wav' }))
    const taskId = await ctx.db.insert('tasks', {
      userId: ownerId,
      folderId,
      type: 'audio-overview-generation',
      title: 'Ordinary audio',
      status: taskStatus,
      createdAt: updatedAt,
      updatedAt,
      audioOverviewRequest: {
        scope: { mode: 'explicit', documentIds: [documentId] },
        documents: [{
          documentId,
          folderId,
          filename: 'notes.txt',
          r2Key: 'fixture/source',
          contentHash: HASH,
          sourceRevision: `sha256:${HASH}`,
        }],
        preferences: { lengthMinutes: 5, complexity: 'beginner' },
        voiceProfile: { hostA: 'asteria', hostB: 'orion' },
        quotaDate: '2026-10-01',
      },
    })
    const jobId = await ctx.db.insert('audioOverviewJobs', {
      userId: ownerId,
      folderId,
      taskId,
      idempotencyKey: 'ordinary_audio_job_0001',
      capabilityHash: CAPABILITY_HASH,
      status: jobStatus,
      stage: jobStage,
      completedTurns: jobStatus === 'completed' ? 1 : 0,
      createdAt: updatedAt,
      updatedAt,
    })
    const manifestId = await ctx.db.insert('audioOverviewSourceManifests', {
      userId: ownerId,
      folderId,
      taskId,
      jobId,
      schemaVersion: 2,
      revision: 'manifest.r1',
      contentHash: HASH,
      planFingerprint: HASH,
      entryCount: 1,
      frozenAt: CLOCK,
    })
    const entryId = await ctx.db.insert('audioOverviewSourceManifestEntries', {
      userId: ownerId,
      jobId,
      manifestId,
      order: 0,
      sourceId: 'source',
      documentId,
      revision: `sha256:${HASH}`,
      contentHash: HASH,
      displayReference: 'Source',
      objectKey: 'fixture/source',
      createdAt: CLOCK,
    })
    const outlineId = await ctx.db.insert('audioOverviewOutlines', {
      userId: ownerId,
      jobId,
      taskId,
      narrativeArc: 'Ordinary audio narrative',
      learningObjectiveCount: 0,
      createdAt: CLOCK,
    })
    const claimLedgerId = await ctx.db.insert('audioOverviewClaimLedgers', {
      userId: ownerId,
      jobId,
      taskId,
      claimCount: 0,
      supportedClaimCount: 0,
      createdAt: CLOCK,
    })
    const episodeId = await ctx.db.insert('audioOverviewEpisodes', {
      userId: ownerId,
      folderId,
      jobId,
      taskId,
      sourceManifestId: manifestId,
      outlineId,
      claimLedgerId,
      schemaVersion: 2,
      title: 'Ordinary audio',
      model: profile.model,
      audioProfileId: profile.id,
      audioProfileVersion: String(profile.version),
      renderer: profile.renderer,
      hostAVoice: profile.hostA.voiceName,
      hostBVoice: profile.hostB.voiceName,
      requestedLengthMinutes: 5,
      complexity: 'beginner',
      status: 'ready',
      sceneCount: 1,
      utteranceCount: 1,
      createdAt: CLOCK,
      updatedAt: CLOCK,
    })
    const sceneId = await ctx.db.insert('audioOverviewScenes', {
      userId: ownerId,
      episodeId,
      jobId,
      order: 0,
      title: 'Scene 0',
      narrativePurpose: 'Explain the concept',
      targetDurationMs: 1_000,
      status: 'ready',
      currentAttempt: 1,
      updatedAt: CLOCK,
    })
    const utteranceId = await ctx.db.insert('audioOverviewUtterances', {
      userId: ownerId,
      episodeId,
      sceneId,
      jobId,
      order: 0,
      sceneOrder: 0,
      speaker: 'host_a',
      text: 'Ordinary explanation.',
      emotionalIntent: 'calm',
      deliveryIntent: 'clear',
      createdAt: CLOCK,
    })
    await ctx.db.insert('audioOverviewUtteranceSources', {
      userId: ownerId,
      episodeId,
      utteranceId,
      manifestEntryId: entryId,
      jobId,
      createdAt: CLOCK,
    })
    const finalArtifactId = await ctx.db.insert('audioOverviewAudioArtifacts', {
      userId: ownerId,
      jobId,
      episodeId,
      kind: 'final',
      status: 'published',
      storageProvider: 'r2',
      objectKey: `audio-overviews/jobs/${jobId}/final/episode.wav`,
      checksumSha256: HASH,
      byteLength: 48_044,
      contentType: 'audio/wav',
      container: 'wav',
      sampleRateHz: 24_000,
      channelCount: 1,
      bitsPerSample: 16,
      durationMs: 1_000,
      createdAt: CLOCK,
      publishedAt: CLOCK,
    })
    const overviewId = await ctx.db.insert('audioOverviews', {
      userId: ownerId,
      folderId,
      title: 'Ordinary audio',
      taskId,
      episodeId,
      finalArtifactId,
      status: 'ready',
      sourceDocumentIds: [documentId],
      turns: [{ speaker: 'host_a', text: 'Ordinary explanation.', audioFileId, durationMs: 1_000 }],
      voiceProfile: { hostA: 'asteria', hostB: 'orion' },
      totalDurationMs: 1_000,
      shareToken: HASH.slice(0, 32),
      publishedAt: CLOCK,
    })
    await ctx.db.patch(episodeId, { finalArtifactId, compatibilityOverviewId: overviewId })
    const interjectionStatus = options.interjectionStatus ?? 'ready'
    const interjectionV2Id = await ctx.db.insert('audioOverviewInterjectionsV2', {
      userId: ownerId,
      audioOverviewId: overviewId,
      jobId,
      episodeId,
      sourceManifestId: manifestId,
      idempotencyKey: 'ordinary_interjection_0001',
      insertedAfterTurnIndex: 0,
      question: 'My ordinary question',
      model: profile.model,
      audioProfileId: profile.id,
      audioProfileVersion: String(profile.version),
      renderer: profile.renderer,
      hostAVoice: profile.hostA.voiceName,
      hostBVoice: profile.hostB.voiceName,
      status: interjectionStatus,
      ...(interjectionStatus === 'scripting' ? { scriptingClaimedAt: options.interjectionClaimedAt ?? CLOCK - 6 * 60_000 } : {}),
      ...(options.interjectionRenderAttemptedAt !== undefined ? { renderAttemptedAt: options.interjectionRenderAttemptedAt } : {}),
      utteranceCount: interjectionStatus === 'ready' || interjectionStatus === 'rendering' ? 2 : 0,
      createdAt: CLOCK,
      updatedAt: CLOCK,
    })
    if (interjectionStatus === 'ready' || interjectionStatus === 'rendering') {
      for (let order = 0; order < 2; order++) {
        const iUtteranceId = await ctx.db.insert('audioOverviewInterjectionUtterances', {
          userId: ownerId,
          interjectionId: interjectionV2Id,
          episodeId,
          order,
          speaker: order === 0 ? 'host_a' : 'host_b',
          text: 'Ordinary answer.',
          createdAt: CLOCK,
        })
        await ctx.db.insert('audioOverviewInterjectionSources', {
          userId: ownerId,
          interjectionId: interjectionV2Id,
          episodeId,
          utteranceId: iUtteranceId,
          manifestEntryId: entryId,
          createdAt: CLOCK,
        })
      }
    }
    if (interjectionStatus === 'ready') {
      const interjectionArtifactId = await ctx.db.insert('audioOverviewAudioArtifacts', {
        userId: ownerId,
        jobId,
        episodeId,
        interjectionId: interjectionV2Id,
        kind: 'interjection',
        status: 'published',
        storageProvider: 'r2',
        objectKey: `audio-overviews/jobs/${jobId}/interjections/${interjectionV2Id}.wav`,
        checksumSha256: HASH,
        byteLength: 48_044,
        contentType: 'audio/wav',
        container: 'wav',
        sampleRateHz: 24_000,
        channelCount: 1,
        bitsPerSample: 16,
        durationMs: 1_000,
        createdAt: CLOCK,
        publishedAt: CLOCK,
      })
      await ctx.db.patch(interjectionV2Id, { artifactId: interjectionArtifactId })
    }
    return {
      folderId,
      documentId,
      taskId,
      jobId,
      episodeId,
      sceneId,
      utteranceId,
      finalArtifactId,
      overviewId,
      interjectionV2Id,
    }
  })
}

async function expireStaleInterjection(t: Backend): Promise<Input> {
  const claimedAt = CLOCK - 6 * 60_000
  const { interjectionV2Id } = await ordinaryAudioFixture(t, {
    interjectionStatus: 'scripting',
    interjectionClaimedAt: claimedAt,
  })
  return { args: { interjectionId: interjectionV2Id, phase: 'scripting', claimedAt } }
}

async function verifiedTurnSetup(t: Backend): Promise<Input> {
  const { jobId, taskId } = await ordinaryAudioFixture(t, {
    jobStatus: 'running',
    jobStage: 'synthesizing',
    taskStatus: 'running',
  })
  const { claimId, storageId } = await t.run(async ctx => {
    const storageId = await ctx.storage.store(new Blob(['ordinary turn audio'], { type: 'audio/wav' }))
    const metadata = await ctx.db.system.get('_storage', storageId)
    if (!metadata) throw new Error('Missing stored audio metadata')
    const expectedSha256 = /^[0-9a-f]{64}$/i.test(metadata.sha256)
      ? metadata.sha256.toLowerCase()
      : Array.from(atob(metadata.sha256), byte => byte.charCodeAt(0).toString(16).padStart(2, '0')).join('')
    const turnId = await ctx.db.insert('audioOverviewJobTurns', {
      jobId,
      taskId,
      userId,
      order: 0,
      speaker: 'host_a',
      text: 'Ordinary turn text.',
      status: 'pending',
      updatedAt: CLOCK,
    })
    const claimId = await ctx.db.insert('audioOverviewUploadClaims', {
      userId,
      taskId,
      jobTurnId: turnId,
      nonce: 'ordinary-upload-nonce',
      expectedSha256,
      expectedSize: metadata.size,
      begunAt: CLOCK - 1_000,
      expiresAt: CLOCK + 60_000,
    })
    await ctx.db.patch(turnId, { uploadClaimId: claimId })
    return { claimId, storageId }
  })
  return { args: { jobId, capability: CAPABILITY, turnOrder: 0, claimId, storageId, durationMs: 1_000 } }
}

async function cancelTaskSetup(t: Backend): Promise<Input> {
  const { taskId } = await ordinaryAudioFixture(t, {
    jobStatus: 'running',
    jobStage: 'preparing',
    taskStatus: 'running',
  })
  return { args: { taskId } }
}

async function staleAudioJobSetup(t: Backend): Promise<Input> {
  await ordinaryAudioFixture(t, {
    jobStatus: 'accepted',
    jobStage: 'accepted',
    taskStatus: 'pending',
    jobUpdatedAt: CLOCK - STALE_JOB_OFFSET,
  })
  return {}
}

async function cleanupStagedMediaSetup(t: Backend): Promise<Input> {
  const { jobId, taskId } = await ordinaryAudioFixture(t, {
    jobStatus: 'cancelled',
    jobStage: 'cancelled',
    taskStatus: 'cancelled',
  })
  await t.run(async ctx => {
    const audioFileId = await ctx.storage.store(new Blob(['staged turn'], { type: 'audio/wav' }))
    await ctx.db.insert('audioOverviewJobTurns', {
      jobId,
      taskId,
      userId,
      order: 0,
      speaker: 'host_a',
      text: 'Cancelled turn',
      status: 'ready',
      audioFileId,
      durationMs: 1_000,
      updatedAt: CLOCK,
    })
  })
  return { args: { jobId } }
}

async function deleteFolderOverviewsSetup(t: Backend): Promise<Input> {
  const { folderId } = await ordinaryAudioFixture(t)
  return { args: { folderId, userId, cursor: null } }
}

async function expiredUploadClaimSetup(t: Backend): Promise<Input> {
  await ordinarySpace(t)
  await t.run(async ctx => {
    await ctx.db.insert('audioOverviewUploadClaims', {
      userId,
      nonce: 'expired-upload-claim',
      expiresAt: CLOCK - 60_000,
    })
  })
  return {}
}

export const audioSetup = {
  async 'audio-interjection-reserve'(t) {
    const { overviewId } = await ordinaryAudioFixture(t)
    return {
      identity: learner,
      args: {
        audioOverviewId: overviewId,
        idempotencyKey: 'ordinary_reserve_interjection_01',
        insertedAfterTurnIndex: 0,
        question: 'What does the source say?',
      },
    }
  },
  'audio-interjection-expire-stale': expireStaleInterjection,
  'scheduled-audio-interjection-expire-stale': expireStaleInterjection,
  async 'audio-interjection-get-owner'(t) {
    const { interjectionV2Id } = await ordinaryAudioFixture(t)
    return { identity: learner, args: { interjectionId: interjectionV2Id } }
  },
  async 'audio-interjection-get-status'(t) {
    const { interjectionV2Id } = await ordinaryAudioFixture(t)
    return { identity: learner, args: { interjectionId: interjectionV2Id } }
  },
  async 'audio-job-claim-provider-budget'(t) {
    const { jobId } = await ordinaryAudioFixture(t, {
      jobStatus: 'running',
      jobStage: 'preparing',
      taskStatus: 'running',
    })
    return { args: { jobId, capability: CAPABILITY, kind: 'entailment-fallback' } }
  },
  async 'audio-job-get-step-context'(t) {
    const { jobId } = await ordinaryAudioFixture(t)
    return { args: { jobId, capability: CAPABILITY } }
  },
  async 'audio-job-begin-script-generation'(t) {
    const { jobId } = await ordinaryAudioFixture(t, {
      jobStatus: 'running',
      jobStage: 'preparing',
      taskStatus: 'running',
    })
    return { args: { jobId, capability: CAPABILITY } }
  },
  'audio-job-complete-verified-turn': verifiedTurnSetup,
  'scheduled-audio-job-complete-verified-turn': verifiedTurnSetup,
  'audio-job-cancel-for-task': cancelTaskSetup,
  'scheduled-audio-job-cancel-for-task': cancelTaskSetup,
  'audio-job-reconcile-stale': staleAudioJobSetup,
  'scheduled-audio-job-reconcile-stale': staleAudioJobSetup,
  'cron-reconcile-stale-audio-jobs': staleAudioJobSetup,
  async 'cron-cleanup-terminal-audio-jobs'(t) {
    await ordinaryAudioFixture(t, {
      jobStatus: 'failed',
      jobStage: 'failed',
      taskStatus: 'failed',
      jobUpdatedAt: CLOCK - TERMINAL_JOB_OFFSET,
    })
    return {}
  },
  'audio-job-cleanup-staged-media': cleanupStagedMediaSetup,
  'scheduled-audio-job-cleanup-staged-media': cleanupStagedMediaSetup,
  async 'audio-v2-get-for-workflow'(t) {
    const { jobId } = await ordinaryAudioFixture(t)
    return { args: { jobId, capability: CAPABILITY } }
  },
  async 'audio-v2-append-alignment-segments'(t) {
    const { jobId, episodeId, finalArtifactId, utteranceId } = await ordinaryAudioFixture(t)
    const alignmentId = await t.run(ctx => ctx.db.insert('audioOverviewAlignments', {
      userId,
      jobId,
      artifactId: finalArtifactId,
      episodeId,
      status: 'pending',
      segmentCount: 0,
      createdAt: CLOCK,
      updatedAt: CLOCK,
    }))
    return {
      args: {
        jobId,
        capability: CAPABILITY,
        alignmentId,
        segments: [{ utteranceId, wordIndex: 0, word: 'Ordinary', startMs: 0, endMs: 500 }],
      },
    }
  },
  async 'audio-overview-delete'(t) {
    const { overviewId } = await ordinaryAudioFixture(t)
    return { identity: learner, args: { id: overviewId } }
  },
  'audio-overview-delete-folder': deleteFolderOverviewsSetup,
  'scheduled-audio-overview-delete-folder': deleteFolderOverviewsSetup,
  'audio-uploads-cleanup-expired': expiredUploadClaimSetup,
  'scheduled-audio-uploads-cleanup-expired': expiredUploadClaimSetup,
  'cron-cleanup-audio-uploads': expiredUploadClaimSetup,
  async 'nitro-audio-interjection-delete'(t) {
    const { cookie, identity, userId: ownerId } = await signedBetterAuthSession(t)
    const { interjectionV2Id } = await ordinaryAudioFixture(t, { ownerId, identity })
    return {
      identity,
      request: {
        method: 'DELETE',
        path: `/api/audio-overview/interjections/${interjectionV2Id}`,
        headers: { cookie, origin: SITE },
      },
    }
  },
  async 'audio-job-admit-teaching-help'(t) {
    const { jobId } = await ordinaryAudioFixture(t, {
      jobStatus: 'running',
      jobStage: 'preparing',
      taskStatus: 'running',
    })
    return {
      args: {
        jobId,
        capability: CAPABILITY,
      },
    }
  },
  async 'audio-interjection-get-owner-delivery'(t) {
    const { interjectionV2Id } = await ordinaryAudioFixture(t)
    return {
      identity: learner,
      args: {
        interjectionId: interjectionV2Id,
        idempotencyKey: 'parity_audio_interjection_delivery_01',
      },
    }
  },
  async 'audio-interjection-claim-scripting'(t) {
    const { interjectionV2Id } = await ordinaryAudioFixture(t, { interjectionStatus: 'reserved' })
    return {
      identity: learner,
      args: {
        interjectionId: interjectionV2Id,
        orchestrationToken: workerOrchestrationToken(),
      },
    }
  },
  async 'audio-interjection-start-rendering'(t) {
    const { interjectionV2Id } = await ordinaryAudioFixture(t, { interjectionStatus: 'scripting' })
    const makeUtterance = (order: 0 | 1) => ({
      speaker: order === 0 ? 'host_a' : 'host_b',
      text: order === 0 ? 'Gravity pulls masses together.' : 'And that matches the frozen source.',
      sourceIds: ['source'],
      claimId: `claim_${order}`,
      claimText: 'Gravity attracts masses together.',
      evidenceQuotes: [{ sourceId: 'source', quote: 'Gravity attracts masses together.' }],
      verification: {
        version: 'claim-entailment.v1',
        utteranceId: interjectionUtteranceVerificationId(String(interjectionV2Id), order),
        model: 'google/gemini-2.5-flash',
        decision: 'entailed',
        reason: 'Directly supported by the frozen manifest source.',
      },
    })
    return {
      identity: learner,
      args: {
        interjectionId: interjectionV2Id,
        orchestrationToken: workerOrchestrationToken(),
        utterances: [makeUtterance(0), makeUtterance(1)],
      },
    }
  },
  async 'audio-interjection-claim-rendering'(t) {
    const { interjectionV2Id } = await ordinaryAudioFixture(t, { interjectionStatus: 'rendering' })
    return {
      identity: learner,
      args: {
        interjectionId: interjectionV2Id,
        orchestrationToken: workerOrchestrationToken(),
      },
    }
  },
  async 'audio-interjection-publish'(t) {
    const { jobId, interjectionV2Id } = await ordinaryAudioFixture(t, {
      interjectionStatus: 'rendering',
      interjectionRenderAttemptedAt: CLOCK,
    })
    return {
      identity: learner,
      args: {
        interjectionId: interjectionV2Id,
        orchestrationToken: workerOrchestrationToken(),
        artifact: {
          objectKey: `audio-overviews/jobs/${jobId}/interjections/${interjectionV2Id}.wav`,
          checksumSha256: HASH,
          byteLength: 48_044,
          contentType: 'audio/wav',
          durationMs: 1_000,
        },
      },
    }
  },
  async 'audio-interjection-fail'(t) {
    const { interjectionV2Id } = await ordinaryAudioFixture(t, { interjectionStatus: 'scripting' })
    return {
      identity: learner,
      args: {
        interjectionId: interjectionV2Id,
        orchestrationToken: workerOrchestrationToken(),
        error: 'Synthetic interjection failure',
      },
    }
  },
  async 'audio-job-request'(t) {
    const { folderId, documentId } = await ordinarySpace(t)
    const roomId = await t.run(async ctx => {
      await ctx.db.patch(documentId, { contentHash: HASH, sourceRevision: `sha256:${HASH}` })
      return await ctx.db.insert('audioOverviewRooms', {
        userId,
        folderId,
        title: 'Ordinary Audio Room',
        createdAt: CLOCK,
        updatedAt: CLOCK,
      })
    })
    const idempotencyKey = 'parity_audio_job_request_01'
    return {
      identity: learner,
      args: {
        folderId,
        roomId,
        scope: { mode: 'explicit', documentIds: [documentId] },
        preferences: { lengthMinutes: 5, complexity: 'beginner' },
        voiceProfile: { hostA: 'asteria', hostB: 'orion' },
        hostNames: { hostA: 'Alex', hostB: 'Sam' },
        idempotencyKey,
        capability: deriveJobCapability(userId, idempotencyKey),
      },
    }
  },
  async 'audio-job-adopt-legacy'(t) {
    const { folderId, documentId } = await ordinarySpace(t)
    const taskId = await t.run(async ctx => {
      await ctx.db.patch(documentId, { contentHash: HASH, sourceRevision: `sha256:${HASH}` })
      const roomId = await ctx.db.insert('audioOverviewRooms', {
        userId,
        folderId,
        title: 'Ordinary Audio Room',
        createdAt: CLOCK,
        updatedAt: CLOCK,
      })
      return await ctx.db.insert('tasks', {
        userId,
        folderId,
        type: 'audio-overview-generation',
        title: 'Legacy ordinary audio',
        status: 'pending',
        createdAt: CLOCK,
        updatedAt: CLOCK,
        audioOverviewRequest: {
          roomId,
          scope: { mode: 'explicit', documentIds: [documentId] },
          documents: [{
            documentId,
            folderId,
            filename: 'notes.txt',
            r2Key: 'fixture/source',
            contentHash: HASH,
            sourceRevision: `sha256:${HASH}`,
          }],
          preferences: { lengthMinutes: 5, complexity: 'beginner' },
          voiceProfile: { hostA: 'asteria', hostB: 'orion' },
          hostNames: { hostA: 'Alex', hostB: 'Sam' },
          quotaDate: '2026-10-01',
        },
      })
    })
    const idempotencyKey = 'parity_audio_job_adopt_01'
    return {
      identity: learner,
      args: {
        taskId,
        idempotencyKey,
        capability: deriveJobCapability(userId, idempotencyKey),
      },
    }
  },
  async 'nitro-audio-step-fail'(t) {
    const { jobId } = await ordinaryAudioFixture(t, {
      jobStatus: 'running',
      jobStage: 'preparing',
      taskStatus: 'running',
    })
    return {
      request: {
        method: 'POST',
        path: '/api/audio-overview/jobs/step',
        headers: {
          'content-type': 'application/json',
          'x-budds-job-capability': CAPABILITY,
        },
        body: JSON.stringify({ jobId: jobId as Id<'audioOverviewJobs'>, stage: 'fail', error: 'Synthetic worker failure' }),
      },
    }
  },
} satisfies Record<string, (t: Backend) => Promise<Input>>
