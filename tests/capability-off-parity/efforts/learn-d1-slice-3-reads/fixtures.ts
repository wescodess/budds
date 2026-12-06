import { Buffer } from 'node:buffer'
import { createHmac } from 'node:crypto'
import { symmetricEncrypt } from 'better-auth/crypto'
import { api, components, internal } from '../../../../convex/_generated/api'
import type { Id } from '../../../../convex/_generated/dataModel'
import { privacyDigest } from '../../../../convex/lib/learnV2ResponsePrivacy'
import type { Backend } from '../../convex-test-adapter'
import { CLOCK, CONVEX, environment, SITE } from '../../environment'

export const learner = {
  name: 'Ordinary learner',
  tokenIdentifier: 'https://fixture.invalid|d1-slice-3-learner',
}
export const userId = learner.tokenIdentifier

export function missingId(table: string, counter = 19_999) {
  return `${counter}${table}`
}

export async function seedEntitledUser(t: Backend, ownerId = userId, name = learner.name) {
  await t.run(async (ctx) => {
    const existing = await ctx.db.query('users')
      .withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', ownerId)).unique()
    const entitlements = {
      learnV2Entitlement: { enabled: true, updatedAt: CLOCK },
      learnAdaptiveExperienceEntitlement: { enabled: true, updatedAt: CLOCK },
    }
    if (existing) {
      await ctx.db.patch(existing._id, entitlements)
    }
    else {
      await ctx.db.insert('users', { tokenIdentifier: ownerId, name, ...entitlements })
    }
  })
}

export async function seedOrdinaryCanvasGraph(t: Backend, ownerId = userId) {
  await seedEntitledUser(t, ownerId)
  return await t.run(async (ctx) => {
    const now = CLOCK
    const folderId = await ctx.db.insert('folders', { userId: ownerId, name: 'Slice 3 sources', documentCount: 0 })
    const learningVoidId = await ctx.db.insert('learningVoids', {
      userId: ownerId, folderId, title: 'Explain gravity', status: 'active', revision: 1, createdAt: now, updatedAt: now,
    })
    const blueprintId = await ctx.db.insert('learnBlueprints', { userId: ownerId, learningVoidId, revision: 1, createdAt: now })
    const blueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', {
      userId: ownerId, blueprintId, learningVoidId, revision: 1, recordRevision: 3, status: 'accepted', createdAt: now, updatedAt: now,
    })
    await ctx.db.patch(learningVoidId, { activeBlueprintRevisionId: blueprintRevisionId })
    const rubric = {
      version: 'learn-v2.assessment.v1' as const,
      kind: 'machine_checkable' as const,
      responseFormat: 'short_text' as const,
      instructions: 'Explain from the evidence.',
      passingScorePercent: 80,
      criteria: [{ key: 'accuracy', description: 'Accurate explanation.', weightPercent: 100 }],
    }
    const objectiveId = await ctx.db.insert('learnObjectives', {
      userId: ownerId, blueprintRevisionId, order: 0, title: 'Explain gravity', assessmentContract: rubric,
    })
    const studyPlanId = await ctx.db.insert('studyPlans', { userId: ownerId, learningVoidId, revision: 1, createdAt: now })
    const studyPlanRevisionId = await ctx.db.insert('studyPlanRevisions', {
      userId: ownerId, studyPlanId, learningVoidId, revision: 1, recordRevision: 5, status: 'accepted',
      blueprintRevisionId, blueprintRecordRevision: 3, createdAt: now,
    })
    await ctx.db.patch(studyPlanId, { activeRevisionId: studyPlanRevisionId })
    const studySessionId = await ctx.db.insert('studySessions', {
      userId: ownerId, studyPlanRevisionId, primaryObjectiveId: objectiveId, status: 'ready', revision: 2,
      scheduledStartAt: now - 1_000, timezone: 'UTC',
    })
    const sessionContentId = await ctx.db.insert('sessionContent', {
      userId: ownerId, studySessionId, studyPlanRevisionId, blueprintRevisionId, objectiveId, revision: 1, status: 'published',
      inputDigest: `sha256:${'a'.repeat(64)}`, generatorVersion: 'learn-v2.session-content.v1', providerModel: 'test/mastery-model',
      assessmentRubricSnapshot: JSON.stringify(rubric), createdAt: now, publishedAt: now,
    })
    await ctx.db.insert('sessionContentBlocks', { userId: ownerId, sessionContentId, order: 0, kind: 'explanation', content: 'Gravity attracts masses.', claimOrdersJson: '[0]' })
    await ctx.db.insert('sessionContentBlocks', { userId: ownerId, sessionContentId, order: 1, kind: 'independent_application', content: 'Explain why an apple falls.', claimOrdersJson: '[0,1]' })
    await ctx.db.insert('sessionContentBlocks', { userId: ownerId, sessionContentId, order: 2, kind: 'worked_example', content: 'The apple accelerates toward Earth.', claimOrdersJson: '[0]' })
    await ctx.db.insert('sessionContentBlocks', { userId: ownerId, sessionContentId, order: 3, kind: 'faded_example', content: 'Think about mass and distance.', claimOrdersJson: '[0]' })
    const sourceIdentityId = await ctx.db.insert('learnSourceIdentities', { userId: ownerId, learningVoidId, origin: 'user_url', externalKey: 'gravity-source' })
    const sourceSnapshotId = await ctx.db.insert('learnSourceSnapshots', {
      userId: ownerId, sourceIdentityId, learningVoidId, blueprintRevisionId, revision: 1, recordRevision: 1,
      status: 'user_accepted', effectiveStatus: 'user_accepted', rightsStatus: 'permitted', conflictStatus: 'clear', createdAt: now,
    })
    await ctx.db.insert('learnObjectiveSources', { userId: ownerId, objectiveId, sourceSnapshotId, coverage: 'strong' })
    const sourceExcerptId = await ctx.db.insert('learnSourceExcerpts', { userId: ownerId, sourceSnapshotId, locator: 'p:1', excerpt: 'Gravity attracts masses.', rightsStatus: 'permitted' })
    const claimId = await ctx.db.insert('sessionContentClaims', { userId: ownerId, sessionContentId, order: 0, claim: 'Gravity attracts masses.', verifierVersion: 'learn-v2.entailment.v2', confidence: 0.95 })
    await ctx.db.insert('learnClaimSupports', {
      userId: ownerId, sessionContentClaimId: claimId, sourceExcerptId, sourceSnapshotId, entailment: 'entailed',
      verifierVersion: 'learn-v2.entailment.v2', confidence: 0.95, conflictStatus: 'clear', evidenceStatus: 'evidence_available',
    })
    const laterSourceIdentityId = await ctx.db.insert('learnSourceIdentities', { userId: ownerId, learningVoidId, origin: 'user_url', externalKey: 'apple-source' })
    const laterSourceSnapshotId = await ctx.db.insert('learnSourceSnapshots', {
      userId: ownerId, sourceIdentityId: laterSourceIdentityId, learningVoidId, blueprintRevisionId, revision: 1, recordRevision: 1,
      status: 'user_accepted', effectiveStatus: 'user_accepted', rightsStatus: 'permitted', conflictStatus: 'clear', createdAt: now,
    })
    await ctx.db.insert('learnObjectiveSources', { userId: ownerId, objectiveId, sourceSnapshotId: laterSourceSnapshotId, coverage: 'strong' })
    const laterExcerptId = await ctx.db.insert('learnSourceExcerpts', { userId: ownerId, sourceSnapshotId: laterSourceSnapshotId, locator: 'p:2', excerpt: 'Earth attracts nearby apples.', rightsStatus: 'permitted' })
    const laterClaimId = await ctx.db.insert('sessionContentClaims', { userId: ownerId, sessionContentId, order: 1, claim: 'Earth attracts nearby apples.', verifierVersion: 'learn-v2.entailment.v2', confidence: 0.95 })
    await ctx.db.insert('learnClaimSupports', {
      userId: ownerId, sessionContentClaimId: laterClaimId, sourceExcerptId: laterExcerptId, sourceSnapshotId: laterSourceSnapshotId,
      entailment: 'entailed', verifierVersion: 'learn-v2.entailment.v2', confidence: 0.95, conflictStatus: 'clear', evidenceStatus: 'evidence_available',
    })
    return { folderId, learningVoidId, blueprintRevisionId, objectiveId, studyPlanRevisionId, studySessionId, sessionContentId, sourceIdentityId, sourceSnapshotId }
  })
}

export async function seedAttachedCanvas(t: Backend) {
  const graph = await seedOrdinaryCanvasGraph(t)
  const attached = await t.withIdentity(learner).mutation(api.learnAdaptiveCanvas.attachReadySession, {
    studySessionId: graph.studySessionId,
    expectedSessionRevision: 2,
    idempotencyKey: 's3_setup_attach_canvas_01',
  })
  if (attached.kind !== 'attached') throw new Error(`Expected attached Canvas, got ${attached.kind}`)
  return { ...graph, threadId: attached.threadId, activityId: attached.activityId }
}

export async function seedStartedCanvas(t: Backend) {
  const attached = await seedAttachedCanvas(t)
  await t.withIdentity(learner).mutation(api.learnV2SessionContent.startStudySession, {
    studySessionId: attached.studySessionId,
    expectedSessionRevision: 2,
    expectedContentRevision: 1,
    idempotencyKey: 's3_setup_start_canvas_01',
  })
  const threadRevision = await t.run(async (ctx) => {
    const thread = await ctx.db.get(attached.threadId)
    if (!thread) throw new Error('Expected started Canvas thread')
    return thread.revision
  })
  return { ...attached, threadRevision }
}

export async function seedStandaloneDraft(t: Backend) {
  await seedEntitledUser(t)
  const created = await t.withIdentity(learner).mutation(api.learnAdaptiveDrafts.createThreadDraft, {
    need: 'Understand thermodynamics',
    intent: 'understand',
    availableTime: '15',
    sourceScope: { kind: 'none' },
    idempotencyKey: 's3_setup_standalone_draft_01',
  })
  if (created.kind !== 'created') throw new Error(`Expected standalone draft, got ${created.kind}`)
  return { threadId: created.thread.id, revision: created.thread.revision }
}

export async function seedStandaloneDiagnostic(t: Backend) {
  const draft = await seedStandaloneDraft(t)
  const owner = t.withIdentity(learner)
  const prepared = await owner.mutation(api.learnAdaptiveClarifications.prepareInitialDecision, {
    threadId: draft.threadId,
    expectedRevision: draft.revision,
    idempotencyKey: 's3_setup_prepare_decision_01',
  })
  if (prepared.kind !== 'ok') throw new Error(`Expected prepareInitialDecision ok, got ${prepared.kind}`)
  let revision = prepared.revision
  if (prepared.value.status === 'pending') {
    const resolved = await owner.mutation(api.learnAdaptiveClarifications.resolveClarification, {
      threadId: draft.threadId,
      expectedRevision: revision,
      idempotencyKey: 's3_setup_resolve_clarification_01',
      resolution: { kind: 'skip' },
    })
    if (resolved.kind !== 'ok') throw new Error(`Expected resolveClarification ok, got ${resolved.kind}`)
    revision = resolved.revision
  }
  const continued = await owner.mutation(api.learnAdaptiveRecovery.continueDraft, {
    threadId: draft.threadId,
    expectedRevision: revision,
    idempotencyKey: 's3_setup_continue_draft_01',
  })
  if (continued.kind !== 'ok') throw new Error(`Expected continueDraft ok, got ${continued.kind}`)
  return { threadId: draft.threadId, activityId: continued.value.activityId, revision: continued.revision }
}

export async function seedBlueprintSourceReview(t: Backend) {
  await seedEntitledUser(t)
  return await t.run(async (ctx) => {
    const folderId = await ctx.db.insert('folders', { userId, name: 'Blueprint Sources', documentCount: 0 })
    const learningVoidId = await ctx.db.insert('learningVoids', {
      userId, folderId, title: 'Thermodynamics', status: 'source_review', revision: 2, createdAt: CLOCK, updatedAt: CLOCK,
    })
    const blueprintId = await ctx.db.insert('learnBlueprints', { userId, learningVoidId, revision: 1, createdAt: CLOCK })
    const blueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', {
      userId,
      blueprintId,
      learningVoidId,
      revision: 1,
      recordRevision: 2,
      status: 'source_review',
      intentVersion: 'learn-v2.blueprint-intent.v1',
      desiredOutcome: 'Master the first law of thermodynamics',
      mode: 'understand',
      desiredDepth: 'working',
      sourcePolicy: 'web_only',
      sessionMinutes: 25,
      createdAt: CLOCK,
      updatedAt: CLOCK,
    })
    const sourceIdentityId = await ctx.db.insert('learnSourceIdentities', {
      userId, learningVoidId, origin: 'user_url', externalKey: 's3-thermo-source',
      publicLocator: 'https://physics.parity.invalid/thermo', title: 'First Law Notes',
    })
    const sourceSnapshotId = await ctx.db.insert('learnSourceSnapshots', {
      userId, sourceIdentityId, learningVoidId, blueprintRevisionId, revision: 1, recordRevision: 1,
      status: 'user_accepted', effectiveStatus: 'user_accepted', rightsStatus: 'permitted', conflictStatus: 'clear',
      publicLocator: 'https://physics.parity.invalid/thermo', createdAt: CLOCK,
    })
    await ctx.db.insert('learnSourceExcerpts', {
      userId, sourceSnapshotId, locator: 'p:1', excerpt: 'Energy is conserved in isolated systems.', rightsStatus: 'permitted',
    })
    return { folderId, learningVoidId, blueprintId, blueprintRevisionId, sourceSnapshotId }
  })
}

export async function seedQueuedBlueprintJob(t: Backend) {
  const bp = await seedBlueprintSourceReview(t)
  const job = await t.withIdentity(learner).mutation(api.learnV2Blueprints.startBlueprintGeneration, {
    learningVoidId: bp.learningVoidId,
    blueprintRevisionId: bp.blueprintRevisionId,
    expectedVoidRevision: 2,
    expectedBlueprintRecordRevision: 2,
    idempotencyKey: 's3_setup_bp_job_01',
  })
  return { ...bp, jobId: job._id, jobRevision: job.revision }
}

export async function seedLeasedBlueprintJob(t: Backend) {
  const queued = await seedQueuedBlueprintJob(t)
  const leased = await t.mutation(internal.learnV2Blueprints.leaseBlueprintGeneration, {
    tokenIdentifier: userId,
    jobId: queued.jobId,
    expectedRevision: queued.jobRevision,
  })
  if (leased.kind !== 'leased') throw new Error(`Expected leased blueprint job, got ${leased.kind}`)
  return { ...queued, leaseToken: leased.leaseToken, jobRevision: leased.revision }
}

export async function seedRunningBlueprintJob(t: Backend) {
  const leased = await seedLeasedBlueprintJob(t)
  const begun = await t.mutation(internal.learnV2Blueprints.beginBlueprintGeneration, {
    tokenIdentifier: userId,
    jobId: leased.jobId,
    leaseToken: leased.leaseToken,
    expectedRevision: leased.jobRevision,
  })
  if (begun.status !== 'running') throw new Error(`Expected running blueprint job, got ${begun.status}`)
  return { ...leased, jobRevision: begun.revision }
}

export function validBlueprintCandidate(sourceSnapshotId: Id<'learnSourceSnapshots'>) {
  return {
    version: 'learn-v2.blueprint-candidate.v1' as const,
    generatorVersion: 'parity-generator.v1',
    milestones: [
      { key: 'foundations', order: 0, title: 'Foundations' },
      { key: 'practice', order: 1, title: 'Practice' },
      { key: 'transfer', order: 2, title: 'Transfer' },
    ],
    objectives: Array.from({ length: 6 }, (_, index) => ({
      key: `objective-${index + 1}`,
      milestoneKey: index < 2 ? 'foundations' : index < 4 ? 'practice' : 'transfer',
      order: index,
      title: `Objective ${index + 1}`,
      capability: `Apply capability ${index + 1} to a bounded case`,
      estimatedMinutes: 25,
      coverage: 'strong' as const,
      sourceSnapshotIds: [sourceSnapshotId],
      gapSourceSnapshotIds: [] as Id<'learnSourceSnapshots'>[],
      prerequisiteObjectiveKeys: index === 0 ? [] : [`objective-${index}`],
      assessmentContract: {
        version: 'learn-v2.assessment.v1' as const,
        kind: 'bounded_rubric' as const,
        responseFormat: 'short_text' as const,
        instructions: `Apply capability ${index + 1} to a novel case.`,
        passingScorePercent: 80 as const,
        criteria: [
          { key: 'accuracy', description: 'Uses accepted evidence accurately.', weightPercent: 60 },
          { key: 'application', description: 'Applies the capability.', weightPercent: 40 },
        ],
      },
    })),
  }
}

export async function seedPilotRoots(t: Backend) {
  return await t.run(async (ctx) => {
    const folderId = await ctx.db.insert('folders', { userId, name: 'Pilot S3', documentCount: 0 })
    const learningVoidId = await ctx.db.insert('learningVoids', {
      userId, folderId, title: 'Pilot Void S3', pilotScoped: true, status: 'draft', revision: 1, createdAt: CLOCK, updatedAt: CLOCK,
    })
    await ctx.db.patch(folderId, { pilotSpaceId: learningVoidId })
    await ctx.db.insert('users', {
      tokenIdentifier: userId, name: learner.name, hasPilotAuthority: true, hasPilotContentIds: true, pilotLearningVoidId: learningVoidId,
    })
    const blueprintId = await ctx.db.insert('learnBlueprints', { userId, learningVoidId, pilotScoped: true, revision: 1, createdAt: CLOCK })
    const blueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', {
      userId, learningVoidId, blueprintId, pilotScoped: true, revision: 1, recordRevision: 1, status: 'draft', createdAt: CLOCK, updatedAt: CLOCK,
    })
    const objectiveId = await ctx.db.insert('learnObjectives', {
      userId, blueprintRevisionId, pilotScoped: true, order: 0, title: 'Equal Groups', depth: 'working',
    })
    const markerId = await ctx.db.insert('learnPilotFolderTombstones', {
      userId, folderId, learningVoidId, objectiveId, creationKey: 'd1-slice-3-pilot-root',
    })
    for (const [table, rowId] of [
      ['folders', folderId],
      ['learningVoids', learningVoidId],
      ['learnBlueprints', blueprintId],
      ['learnBlueprintRevisions', blueprintRevisionId],
      ['learnObjectives', objectiveId],
    ] as const) {
      await ctx.db.insert('learnPilotRetirementRows', { markerId, table, rowId, deleted: false })
      await ctx.db.insert('learnPilotContentIds', { userId, rowId })
    }
    return { folderId, learningVoidId, markerId }
  })
}

export async function seedPilotInventoryPageInput(t: Backend) {
  const { markerId } = await seedPilotRoots(t)
  const walk = { id: 'd1-slice-3-inventory-walk', expiresAt: CLOCK + 86_400_000 }
  const cursor = { markerId, tableIndex: 0, pageCursor: null, walk }
  const nextDigest = await privacyDigest(cursor)
  await t.run(async (ctx) => {
    await ctx.db.insert('learnPilotInventoryFrontiers', {
      markerId,
      walkId: walk.id,
      depth: 0,
      expiresAt: walk.expiresAt,
      data: JSON.stringify({
        request: 'prior-page-request',
        next: nextDigest,
        page: {
          markerId,
          table: 'attemptAnswers',
          tableIndex: 0,
          tableCount: 1,
          rowsChecked: 0,
          unresolvedRows: 0,
          matches: {
            classicOrForeignRows: 0,
            chatSources: 0,
            contributionSources: 0,
            cleanupReferences: 0,
            savedScopes: 0,
            extraObjectives: 0,
          },
          next: null,
        },
      }),
    })
  })
  return { args: { markerId, tableIndex: 0, cursor } }
}

function modPow(base: bigint, exp: bigint, mod: bigint) {
  let result = 1n
  let b = base % mod
  let e = exp
  while (e > 0n) {
    if (e & 1n) result = (result * b) % mod
    e >>= 1n
    b = (b * b) % mod
  }
  return result
}

function isProbablePrime(n: bigint) {
  if (n < 2n) return false
  const witnesses = [2n, 3n, 5n, 7n, 11n, 13n, 17n, 19n, 23n, 29n, 31n, 37n]
  for (const p of witnesses) {
    if (n === p) return true
    if (n % p === 0n) return false
  }
  let d = n - 1n
  let s = 0
  while ((d & 1n) === 0n) { d >>= 1n; s++ }
  for (const a of witnesses) {
    let x = modPow(a, d, n)
    if (x === 1n || x === n - 1n) continue
    let composite = true
    for (let r = 1; r < s; r++) {
      x = (x * x) % n
      if (x === n - 1n) { composite = false; break }
    }
    if (composite) return false
  }
  return true
}

function nextPrime(start: bigint) {
  let n = start | 1n
  while (!isProbablePrime(n)) n += 2n
  return n
}

function modInverse(a: bigint, m: bigint) {
  let [oldR, r] = [a, m]
  let [oldS, s] = [1n, 0n]
  while (r !== 0n) {
    const q = oldR / r
    ;[oldR, r] = [r, oldR - q * r]
    ;[oldS, s] = [s, oldS - q * s]
  }
  return ((oldS % m) + m) % m
}

function bigintBase64Url(n: bigint, byteLength?: number) {
  let hex = n.toString(16)
  if (hex.length % 2) hex = `0${hex}`
  if (byteLength) hex = hex.padStart(byteLength * 2, '0')
  return Buffer.from(hex, 'hex').toString('base64url')
}

let cachedRs256Jwk: { publicWebKey: Record<string, string>, privateWebKey: Record<string, string> } | undefined

function deterministicRs256Jwk() {
  if (cachedRs256Jwk) return cachedRs256Jwk
  const p = nextPrime((1n << 1023n) + (1n << 1022n) + 0x123456789abcdef1n)
  const q = nextPrime((1n << 1023n) + (1n << 1022n) + 0x987654321fedcba3n)
  const n = p * q
  const e = 65537n
  const phi = (p - 1n) * (q - 1n)
  const d = modInverse(e, phi)
  const nEnc = bigintBase64Url(n, 256)
  const eEnc = bigintBase64Url(e)
  cachedRs256Jwk = {
    publicWebKey: { kty: 'RSA', n: nEnc, e: eEnc },
    privateWebKey: {
      kty: 'RSA', n: nEnc, e: eEnc, d: bigintBase64Url(d, 256),
      p: bigintBase64Url(p, 128), q: bigintBase64Url(q, 128),
      dp: bigintBase64Url(d % (p - 1n), 128), dq: bigintBase64Url(d % (q - 1n), 128),
      qi: bigintBase64Url(modInverse(q, p), 128),
    },
  }
  return cachedRs256Jwk
}

export async function signedBetterAuthSession(t: Backend, email = 'slice3-ordinary@parity.invalid') {
  const secret = environment.BETTER_AUTH_SECRET
  if (!secret) throw new Error('Missing pinned BETTER_AUTH_SECRET')
  const { publicWebKey, privateWebKey } = deterministicRs256Jwk()
  const encryptedPrivateKey = await symmetricEncrypt({ key: secret, data: JSON.stringify(privateWebKey) })
  await t.mutation(components.betterAuth.adapter.create, {
    input: {
      model: 'jwks',
      data: { publicKey: JSON.stringify(publicWebKey), privateKey: JSON.stringify(encryptedPrivateKey), createdAt: CLOCK, alg: 'RS256' },
    },
  })
  const createdUser = await t.mutation(components.betterAuth.adapter.create, {
    input: {
      model: 'user',
      data: { name: 'Ordinary learner', email, emailVerified: true, createdAt: CLOCK, updatedAt: CLOCK },
    },
  }) as { _id: string }
  const sessionToken = 's3-ordinary-parity-session-token-01'
  await t.mutation(components.betterAuth.adapter.create, {
    input: {
      model: 'session',
      data: { token: sessionToken, userId: createdUser._id, expiresAt: CLOCK + 30 * 86_400_000, createdAt: CLOCK, updatedAt: CLOCK },
    },
  })
  const signature = createHmac('sha256', secret).update(sessionToken).digest('base64')
  const cookie = `__Secure-better-auth.session_token=${encodeURIComponent(`${sessionToken}.${signature}`)}`
  const tokenIdentifier = `${CONVEX}|${createdUser._id}`
  const identity = { name: 'Ordinary learner', subject: createdUser._id, issuer: CONVEX, tokenIdentifier }
  const tokenRes = await t.fetch('/api/auth/convex/token', { headers: { cookie, origin: SITE } })
  if (tokenRes.status !== 200) throw new Error(`Better Auth cookie verification failed (${tokenRes.status})`)
  await t.withIdentity(identity).mutation(api.users.upsertUser, {})
  return { cookie, identity, userId: tokenIdentifier }
}
