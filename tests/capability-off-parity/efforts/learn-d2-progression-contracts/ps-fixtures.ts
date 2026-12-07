import { Buffer } from 'node:buffer'
import { createHmac } from 'node:crypto'
import { symmetricEncrypt } from 'better-auth/crypto'
import { api, components } from '../../../../convex/_generated/api'
import type { Id } from '../../../../convex/_generated/dataModel'
import type { Backend } from '../../convex-test-adapter'
import { CLOCK, CONVEX, environment, SITE } from '../../environment'

export const learner = { name: 'Ordinary learner', tokenIdentifier: 'https://fixture.invalid|ordinary-learner' }
export const userId = learner.tokenIdentifier

export function missingId(table: string, counter = 19_999) {
  return `${counter}${table}`
}

export async function ordinaryUser(t: Backend, identity = learner) {
  await t.withIdentity(identity).mutation(api.users.upsertUser, {})
}

export async function ordinarySpace(t: Backend, ownerId = userId, identity = learner) {
  await ordinaryUser(t, identity)
  return await t.run(async ctx => {
    const folderId = await ctx.db.insert('folders', { userId: ownerId, name: 'Ordinary folder', documentCount: 1 })
    const learningVoidId = await ctx.db.insert('learningVoids', { userId: ownerId, folderId, title: 'Ordinary Void', status: 'draft',
      revision: 1, createdAt: CLOCK, updatedAt: CLOCK })
    const documentId = await ctx.db.insert('documents', { userId: ownerId, folderId, filename: 'notes.txt', status: 'success', fileSize: 12 })
    return { folderId, learningVoidId, documentId }
  })
}

export async function ordinaryCanvasGraph(t: Backend, ownerId = userId) {
  return await t.run(async ctx => {
    const now = CLOCK
    const folderId = await ctx.db.insert('folders', { userId: ownerId, name: 'Canvas sources', documentCount: 0 })
    const learningVoidId = await ctx.db.insert('learningVoids', { userId: ownerId, folderId, title: 'Explain gravity', status: 'active', revision: 1, createdAt: now, updatedAt: now })
    const blueprintId = await ctx.db.insert('learnBlueprints', { userId: ownerId, learningVoidId, revision: 1, createdAt: now })
    const blueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', { userId: ownerId, blueprintId, learningVoidId, revision: 1, recordRevision: 3, status: 'accepted', createdAt: now, updatedAt: now })
    await ctx.db.patch(learningVoidId, { activeBlueprintRevisionId: blueprintRevisionId })
    const rubric = {
      version: 'learn-v2.assessment.v1' as const,
      kind: 'machine_checkable' as const,
      responseFormat: 'short_text' as const,
      instructions: 'Explain from the evidence.',
      passingScorePercent: 80,
      criteria: [{ key: 'accuracy', description: 'Accurate explanation.', weightPercent: 100 }],
    }
    const objectiveId = await ctx.db.insert('learnObjectives', { userId: ownerId, blueprintRevisionId, order: 0, title: 'Explain gravity', assessmentContract: rubric })
    const studyPlanId = await ctx.db.insert('studyPlans', { userId: ownerId, learningVoidId, revision: 1, createdAt: now })
    const studyPlanRevisionId = await ctx.db.insert('studyPlanRevisions', { userId: ownerId, studyPlanId, learningVoidId, revision: 1, recordRevision: 5, status: 'accepted', blueprintRevisionId, blueprintRecordRevision: 3, createdAt: now })
    await ctx.db.patch(studyPlanId, { activeRevisionId: studyPlanRevisionId })
    const studySessionId = await ctx.db.insert('studySessions', { userId: ownerId, studyPlanRevisionId, primaryObjectiveId: objectiveId, status: 'ready', revision: 2, scheduledStartAt: now - 1_000, timezone: 'UTC' })
    const sessionContentId = await ctx.db.insert('sessionContent', { userId: ownerId, studySessionId, studyPlanRevisionId, blueprintRevisionId, objectiveId, revision: 1, status: 'published', inputDigest: `sha256:${'a'.repeat(64)}`, generatorVersion: 'learn-v2.session-content.v1', providerModel: 'test/mastery-model', assessmentRubricSnapshot: JSON.stringify(rubric), createdAt: now, publishedAt: now })
    await ctx.db.insert('sessionContentBlocks', { userId: ownerId, sessionContentId, order: 0, kind: 'explanation', content: 'Gravity attracts masses.', claimOrdersJson: '[0]' })
    await ctx.db.insert('sessionContentBlocks', { userId: ownerId, sessionContentId, order: 1, kind: 'independent_application', content: 'Explain why an apple falls.', claimOrdersJson: '[0,1]' })
    await ctx.db.insert('sessionContentBlocks', { userId: ownerId, sessionContentId, order: 2, kind: 'worked_example', content: 'The apple accelerates toward Earth.', claimOrdersJson: '[0]' })
    await ctx.db.insert('sessionContentBlocks', { userId: ownerId, sessionContentId, order: 3, kind: 'faded_example', content: 'Think about mass and distance.', claimOrdersJson: '[0]' })
    const sourceIdentityId = await ctx.db.insert('learnSourceIdentities', { userId: ownerId, learningVoidId, origin: 'user_url', externalKey: 'gravity-source' })
    const sourceSnapshotId = await ctx.db.insert('learnSourceSnapshots', { userId: ownerId, sourceIdentityId, learningVoidId, blueprintRevisionId, revision: 1, recordRevision: 1, status: 'user_accepted', effectiveStatus: 'user_accepted', rightsStatus: 'permitted', conflictStatus: 'clear', createdAt: now })
    await ctx.db.insert('learnObjectiveSources', { userId: ownerId, objectiveId, sourceSnapshotId, coverage: 'strong' })
    const sourceExcerptId = await ctx.db.insert('learnSourceExcerpts', { userId: ownerId, sourceSnapshotId, locator: 'p:1', excerpt: 'Gravity attracts masses.', rightsStatus: 'permitted' })
    const claimId = await ctx.db.insert('sessionContentClaims', { userId: ownerId, sessionContentId, order: 0, claim: 'Gravity attracts masses.', verifierVersion: 'learn-v2.entailment.v2', confidence: 0.95 })
    await ctx.db.insert('learnClaimSupports', { userId: ownerId, sessionContentClaimId: claimId, sourceExcerptId, sourceSnapshotId, entailment: 'entailed', verifierVersion: 'learn-v2.entailment.v2', confidence: 0.95, conflictStatus: 'clear', evidenceStatus: 'evidence_available' })
    const laterSourceIdentityId = await ctx.db.insert('learnSourceIdentities', { userId: ownerId, learningVoidId, origin: 'user_url', externalKey: 'apple-source' })
    const laterSourceSnapshotId = await ctx.db.insert('learnSourceSnapshots', { userId: ownerId, sourceIdentityId: laterSourceIdentityId, learningVoidId, blueprintRevisionId, revision: 1, recordRevision: 1, status: 'user_accepted', effectiveStatus: 'user_accepted', rightsStatus: 'permitted', conflictStatus: 'clear', createdAt: now })
    await ctx.db.insert('learnObjectiveSources', { userId: ownerId, objectiveId, sourceSnapshotId: laterSourceSnapshotId, coverage: 'strong' })
    const laterExcerptId = await ctx.db.insert('learnSourceExcerpts', { userId: ownerId, sourceSnapshotId: laterSourceSnapshotId, locator: 'p:2', excerpt: 'Earth attracts nearby apples.', rightsStatus: 'permitted' })
    const laterClaimId = await ctx.db.insert('sessionContentClaims', { userId: ownerId, sessionContentId, order: 1, claim: 'Earth attracts nearby apples.', verifierVersion: 'learn-v2.entailment.v2', confidence: 0.95 })
    await ctx.db.insert('learnClaimSupports', { userId: ownerId, sessionContentClaimId: laterClaimId, sourceExcerptId: laterExcerptId, sourceSnapshotId: laterSourceSnapshotId, entailment: 'entailed', verifierVersion: 'learn-v2.entailment.v2', confidence: 0.95, conflictStatus: 'clear', evidenceStatus: 'evidence_available' })
    return { folderId, learningVoidId, blueprintRevisionId, objectiveId, studyPlanRevisionId, studySessionId, sessionContentId, sourceIdentityId, sourceSnapshotId }
  })
}

export async function ordinaryCourse(t: Backend, folderId: Id<'folders'>, ownerId = userId, sectionCount = 1) {
  return await t.run(async ctx => {
    const outlineSections = Array.from({ length: sectionCount }, (_, order) => ({
      title: `Ordinary section ${order}`,
      description: `Section ${order} overview`,
      knowledgeType: 'factual',
      order,
    }))
    const courseId = await ctx.db.insert('courses', {
      userId: ownerId,
      folderId,
      title: 'Ordinary course',
      status: 'ready',
      sourceType: 'folder',
      sourceConfidence: { docCount: 1, webPercent: 0 },
      pace: 'steady',
      outlineSections,
      completedSectionCount: sectionCount,
      totalSectionCount: sectionCount,
      webSearchEnabled: false,
      createdAt: CLOCK,
      updatedAt: CLOCK,
    })
    const sectionIds: Id<'courseSections'>[] = []
    for (let order = 0; order < sectionCount; order++) {
      sectionIds.push(await ctx.db.insert('courseSections', {
        courseId,
        userId: ownerId,
        order,
        title: `Ordinary section ${order}`,
        knowledgeType: 'factual',
        status: 'completed',
        masteryLevel: 'new',
        contentBlocks: [{ type: 'text', order: 0, content: `Ordinary section ${order} content.` }],
      }))
    }
    return { courseId, sectionIds, sectionId: sectionIds[0]! }
  })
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
  while ((d & 1n) === 0n) {
    d >>= 1n
    s++
  }
  for (const a of witnesses) {
    let x = modPow(a, d, n)
    if (x === 1n || x === n - 1n) continue
    let composite = true
    for (let r = 1; r < s; r++) {
      x = (x * x) % n
      if (x === n - 1n) {
        composite = false
        break
      }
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
      kty: 'RSA',
      n: nEnc,
      e: eEnc,
      d: bigintBase64Url(d, 256),
      p: bigintBase64Url(p, 128),
      q: bigintBase64Url(q, 128),
      dp: bigintBase64Url(d % (p - 1n), 128),
      dq: bigintBase64Url(d % (q - 1n), 128),
      qi: bigintBase64Url(modInverse(q, p), 128),
    },
  }
  return cachedRs256Jwk
}

export async function signedBetterAuthSession(
  t: Backend,
  email = 'ordinary@parity.invalid',
  options: { sessionUpdatedAt?: number, verifyToken?: boolean } = {},
) {
  const secret = environment.BETTER_AUTH_SECRET
  if (!secret) throw new Error('Missing pinned BETTER_AUTH_SECRET for Better Auth fixture')

  const { publicWebKey, privateWebKey } = deterministicRs256Jwk()
  const encryptedPrivateKey = await symmetricEncrypt({ key: secret, data: JSON.stringify(privateWebKey) })
  await t.mutation(components.betterAuth.adapter.create, {
    input: {
      model: 'jwks',
      data: {
        publicKey: JSON.stringify(publicWebKey),
        privateKey: JSON.stringify(encryptedPrivateKey),
        createdAt: CLOCK,
        alg: 'RS256',
      },
    },
  })

  const createdUser = await t.mutation(components.betterAuth.adapter.create, {
    input: {
      model: 'user',
      data: { name: 'Ordinary learner', email, emailVerified: true, createdAt: CLOCK, updatedAt: CLOCK },
    },
  }) as { _id: string }

  const sessionToken = 'ordinary-parity-session-token-01'
  const sessionUpdatedAt = options.sessionUpdatedAt ?? CLOCK
  await t.mutation(components.betterAuth.adapter.create, {
    input: {
      model: 'session',
      data: {
        token: sessionToken,
        userId: createdUser._id,
        expiresAt: sessionUpdatedAt + 30 * 86_400_000,
        createdAt: sessionUpdatedAt,
        updatedAt: sessionUpdatedAt,
      },
    },
  })

  const signature = createHmac('sha256', secret).update(sessionToken).digest('base64')
  const signedValue = encodeURIComponent(`${sessionToken}.${signature}`)
  const cookie = `__Secure-better-auth.session_token=${signedValue}`
  const tokenIdentifier = `${CONVEX}|${createdUser._id}`
  const identity = { name: 'Ordinary learner', subject: createdUser._id, issuer: CONVEX, tokenIdentifier }

  if (options.verifyToken !== false) {
    // Verify the signed cookie exchanges for a real Convex JWT before snapshot capture.
    const tokenRes = await t.fetch('/api/auth/convex/token', { headers: { cookie, origin: SITE } })
    if (tokenRes.status !== 200) {
      throw new Error(`Better Auth cookie verification failed (${tokenRes.status}): ${await tokenRes.text()}`)
    }
    const body = await tokenRes.json() as { token?: string }
    if (!body.token) throw new Error('Better Auth token exchange returned no JWT')
  }

  await ordinaryUser(t, identity)
  return { cookie, identity, userId: tokenIdentifier, authUserId: createdUser._id }
}
