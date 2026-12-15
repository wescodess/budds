import { createRequire, syncBuiltinESMExports } from 'node:module'
import nodeCrypto, { createHash } from 'node:crypto'
import type { FunctionArgs } from 'convex/server'
import type { JSONValue, Value } from 'convex/values'
import { unzipSync } from 'fflate'
import betterAuthTest from '@convex-dev/better-auth/test'
import type { EventHandler } from 'h3'
import { expect, vi } from 'vitest'
import { api, components, internal } from '../../../convex/_generated/api'
import { getConvexTokenIdentifier } from '../../../server/utils/convex-identity'
import { deriveAudioOverviewJobCapability } from '../../../server/utils/audio-overview-job-auth'
import { SERVER_DEFAULT_MODEL, isAllowedModel } from '../../../server/utils/models'
import { fetchFolderDocs } from '../../../server/utils/r2-folder'
import { buildQuizPrompt, parseQuizResponse } from '../../../server/utils/quiz-prompt'
import { buildFlashcardPrompt, parseFlashcardResponse } from '../../../server/utils/flashcard-prompt'
import { buildOutlinePrompt, parseOutlineResponse } from '../../../server/utils/outline-prompt'
import { getErrorMessage, getErrorStatusCode } from '../../../shared/errors'
import { measuredModules, normalizeDocs, type Backend, type TableSnapshot } from './registration-parity'
import { episodeProfileFields, seedCalendarConnection, seedRegistration, userId, type RegistrationSeed } from './registration-parity-inputs'

const h3 = createRequire(import.meta.resolve('nuxt'))('h3') as typeof import('h3')
const site = 'http://localhost:3002'
const issuer = 'http://localhost:3211'
const audioFixtureKey = 'registration-audio-fixture'
const password = 'parity-fixture-account-password'
const sessionToken = `fixture.${Buffer.from(JSON.stringify({ iss: 'https://parity.example', sub: 'ordinary-registration' })).toString('base64url')}.fixture`

export function configureHttpParity() {
  for (const name of ['defineEventHandler', 'createError', 'readBody', 'readValidatedBody', 'getQuery', 'getRouterParam', 'getRequestHeader',
    'getRequestURL', 'getRequestHeaders', 'getCookie', 'setCookie', 'deleteCookie', 'setHeader', 'setHeaders', 'setResponseHeader',
    'setResponseStatus', 'send', 'sendStream', 'sendRedirect', 'getHeader', 'getHeaders', 'appendHeader', 'appendResponseHeader'] as const)
    vi.stubGlobal(name, h3[name])
  vi.stubGlobal('getConvexTokenIdentifier', getConvexTokenIdentifier)
  vi.stubGlobal('SERVER_DEFAULT_MODEL', SERVER_DEFAULT_MODEL)
  vi.stubGlobal('isAllowedModel', isAllowedModel)
  vi.stubGlobal('fetchFolderDocs', fetchFolderDocs)
  vi.stubGlobal('buildQuizPrompt', buildQuizPrompt)
  vi.stubGlobal('parseQuizResponse', parseQuizResponse)
  vi.stubGlobal('buildFlashcardPrompt', buildFlashcardPrompt)
  vi.stubGlobal('parseFlashcardResponse', parseFlashcardResponse)
  vi.stubGlobal('buildOutlinePrompt', buildOutlinePrompt)
  vi.stubGlobal('parseOutlineResponse', parseOutlineResponse)
  vi.stubGlobal('getErrorMessage', getErrorMessage)
  vi.stubGlobal('getErrorStatusCode', getErrorStatusCode)
  vi.stubGlobal('useRuntimeConfig', () => ({ public: { siteUrl: site, convex: { url: 'https://parity.invalid' } },
    siteUrl: site, convexSiteUrl: issuer, audioOverviewJobSecret: audioFixtureKey, calendarTokenEncryptionKey: 'fixture-only-calendar-signing-value',
    audioOverviewWorkerToken: 'fixture-only-audio-workflow-worker', quizAssessmentWriteSecret: 'quiz-registration-fixture',
    r2Endpoint: 'https://objects.parity.invalid', r2AccessKeyId: 'fixture-r2-access', r2SecretAccessKey: 'fixture-r2-signing',
    r2BucketName: 'fixture' }))
  vi.stubEnv('CONVEX_URL', 'https://parity.invalid')
  vi.stubEnv('AUDIO_OVERVIEW_JOB_SECRET', audioFixtureKey)
  vi.stubEnv('QUIZ_ASSESSMENT_WRITE_SECRET', 'quiz-registration-fixture')
  vi.stubGlobal('generateCompletion', async () => ({
    choices: [{ message: { content: 'Gravity attracts masses.' } }], model: SERVER_DEFAULT_MODEL,
    usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
  }))
  vi.stubGlobal('searchDocuments', async () => ({ data: [] }))
}

function pinNodeRandomBytes() {
  vi.spyOn(nodeCrypto, 'randomBytes').mockImplementation((size, callback) => {
    const bytes = Buffer.alloc(size, 23)
    callback?.(null, bytes)
    return bytes
  })
  syncBuiltinESMExports()
}

type RequestInput = { params?: Record<string, string>, query?: Record<string, string>, body?: JSONValue, headers?: Record<string, string> }

export async function prepareHttpRequest(t: Backend, name: string, f: RegistrationSeed): Promise<RequestInput> {
  const { ids, teaching } = f
  const scope = { folderId: ids.folders!, resourceIds: [ids.documents!] }
  const chat = { query: 'Explain gravity', model: SERVER_DEFAULT_MODEL }
  if (name.includes('/learn-v2/calendar/')) vi.stubEnv('LEARN_V2_CALENDAR_ENABLED', 'true')
  if (name === 'GET /api/learn-v2/calendar/connect') pinNodeRandomBytes()
  if (/^POST \/api\/(?:course\/generate-outline|quiz\/(?:generate|topics)|flashcards\/generate)$/u.test(name)) {
    const content = JSON.stringify({ title: 'Gravity', topics: ['Gravity'], sections: [
      { title: 'Gravity', description: 'Explain how masses attract.', knowledgeType: 'factual', order: 0 },
    ], questions: [{ order: 0, type: 'multiple-choice', question: 'What attracts nearby masses?',
      options: ['Gravity', 'Light', 'Heat', 'Sound'], correctAnswer: 'Gravity', explanation: 'Gravity attracts masses.', sourceIndex: 0 }],
    cards: [{ order: 0, front: 'What attracts masses?', back: 'Gravity', sourceIndex: 0 }] })
    vi.stubGlobal('generateCompletion', async () => ({ choices: [{ message: { content } }], model: SERVER_DEFAULT_MODEL,
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }))
  }
  vi.stubGlobal('searchDocuments', async () => ({ data: [{ id: 'fixture-chunk', content: 'Gravity attracts masses.', score: 1,
    attributes: { folderId: ids.folders!, documentId: ids.documents!, filename: 'fixture.txt', userId,
      contentHash: 'a'.repeat(64), sourceRevision: 'source.r1' } }] }))
  vi.stubGlobal('fetch', async (input: string | URL | Request) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    if (url.hostname !== 'objects.parity.invalid') throw new Error('Fixture provider is offline')
    if (url.pathname.endsWith('.wav')) return new Response(new Uint8Array(44), {
      status: 206, headers: { 'content-length': '44', 'content-range': 'bytes 0-43/48044' },
    })
    return new Response('Gravity attracts masses.', { headers: { 'x-amz-meta-filename': 'fixture.txt',
      'x-amz-meta-contenthash': 'a'.repeat(64), 'x-amz-meta-sourcerevision': 'source.r1' } })
  })
  const audioRange = { range: 'bytes=0-43' }
  switch (name) {
    case 'GET /api/learn/section-cache-payload': return { query: { sectionId: teaching.sectionId } }
    case 'POST /api/e2e/session':
      configureNativeAuth(t)
      vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(input instanceof Request ? input.url : String(input))
        if (url.origin !== issuer || url.pathname !== '/api/auth/sign-up/email') throw new Error('Fixture provider is offline')
        return await t.fetch(url.pathname, init)
      })
      return { body: { email: 'bootstrap@parity.invalid', name: 'Parity bootstrap', password },
        headers: { 'x-budds-e2e-token': e2eFixtureToken } }
    case 'POST /api/chat/general': return { body: chat }
    case 'POST /api/rag/chat': return { body: { ...scope, ...chat, documentIds: [ids.documents!], stream: false } }
    case 'POST /api/rag/search': return { body: { ...scope, query: chat.query } }
    case 'POST /api/course/generate-outline':
      await t.run(ctx => ctx.db.patch(teaching.courseId, { status: 'generating' }))
      return { body: { courseId: teaching.courseId } }
    case 'POST /api/course/generate-section': return { body: { courseId: teaching.courseId, sectionId: teaching.sectionId } }
    case 'POST /api/flashcards/generate': {
      const taskId = await t.run(ctx => ctx.db.insert('tasks', { userId, folderId: f.graph.folderId,
        type: 'flashcard-generation', title: 'Parity deck', status: 'running', createdAt: Date.now(), updatedAt: Date.now() }))
      return { body: { ...scope, model: chat.model, roomId: teaching.roomId, taskId } }
    }
    case 'POST /api/quiz/generate': return { body: { ...scope, model: chat.model, questionCount: 3 } }
    case 'POST /api/quiz/topics': return { body: scope }
    case 'POST /api/quiz/assess-attempt': return { body: { attemptId: teaching.attemptId } }
    case 'DELETE /api/audio-overview/interjections/:interjectionId':
    case 'GET /api/audio-overview/interjections/:interjectionId/media': return { params: { interjectionId: teaching.interjectionV2Id }, headers: audioRange }
    case 'GET /api/audio-overview/media/:artifactId': return { params: { artifactId: teaching.artifactId }, headers: audioRange }
    case 'GET /api/audio-overview/public/:token/media': return { params: { token: teaching.token }, headers: audioRange }
    case 'POST /api/audio-overview/interject': {
      const key = 'ordinary-audio-interjection'
      await t.run(async (ctx) => {
        const row = (await ctx.db.get(teaching.interjectionV2Id))!
        await ctx.db.patch(row.episodeId, episodeProfileFields)
        await ctx.db.patch(row._id, { ...episodeProfileFields, idempotencyKey: key })
      })
      return { body: { overviewId: teaching.overviewId, insertedAfterTurnIndex: 0, question: 'My own question' },
        headers: { 'idempotency-key': key } }
    }
    case 'POST /api/audio-overview/generate': {
      const roomId = await t.run(ctx => ctx.db.insert('audioOverviewRooms', { userId, title: 'Parity room',
        folderId: f.graph.folderId, createdAt: Date.now(), updatedAt: Date.now() }))
      return { body: { folderId: ids.folders!, roomId, idempotencyKey: 'ordinary_parity_audio',
        scope: { mode: 'explicit', documentIds: [ids.documents!] }, preferences: { lengthMinutes: 5, complexity: 'beginner' },
        hostNames: { hostA: 'Alex', hostB: 'Casey' } } }
    }
    case 'POST /api/audio-overview/jobs/step': {
      const capability = await deriveAudioOverviewJobCapability(audioFixtureKey, userId, 'teaching_audio_job')
      const jobId = teaching.jobId
      await t.run(ctx => ctx.db.patch(jobId, { capabilityHash: createHash('sha256').update(capability).digest('base64url') }))
      return { body: { jobId, stage: 'prepare' }, headers: { 'x-budds-job-capability': capability } }
    }
    case 'GET /api/calendar/callback':
    case 'GET /api/learn-v2/calendar/callback': return { query: { error: 'access_denied' } }
    default: return {}
  }
}

export async function httpResponse(response: Response): Promise<JSONValue> {
  const contentType = response.headers.get('content-type') ?? ''
  const headers = Object.fromEntries(response.headers.entries())
  const bytes = new Uint8Array(await response.arrayBuffer())
  const body: JSONValue = contentType.includes('application/zip') ? Object.fromEntries(Object.entries(unzipSync(bytes))
    .map(([name, contents]) => [name, new TextDecoder().decode(contents)]))
    : contentType.includes('application/json') && bytes.length ? JSON.parse(new TextDecoder().decode(bytes))
      : new TextDecoder().decode(bytes)
  return { status: response.status, headers, body }
}

export async function invokeHttp(name: string, load: () => Promise<unknown>, input: RequestInput): Promise<JSONValue> {
  const [method, route] = name.split(' ') as [string, string]
  const { default: handler } = await load() as { default: EventHandler }
  const pending: Promise<unknown>[] = []
  let referenceError: ReferenceError | undefined
  const app = h3.createApp({ debug: false })
  app.use(h3.eventHandler(async (event) => {
    event.context.convexToken = sessionToken
    event.context.params = input.params ?? {}
    event.context.waitUntil = (promise: Promise<unknown>) => { pending.push(promise) }
    event.context.cloudflare = { env: { AUDIO_OVERVIEW_WORKFLOW: { fetch: async () => Response.json({ instanceId: 'fixture-workflow' }) } } }
    try { return await handler(event) }
    catch (error) {
      if (error instanceof ReferenceError) referenceError = error
      throw error
    }
  }))
  const path = route.replace(/:([\w-]+)/gu, (_match, param) => encodeURIComponent(input.params?.[param] ?? 'ordinary'))
  const req = new Request(`${site}${path}?${new URLSearchParams(input.query)}`, {
    method: method === 'ANY' ? 'GET' : method,
    ...(input.body ? { body: JSON.stringify(input.body) } : {}),
    headers: { origin: site, 'content-type': 'application/json', ...input.headers },
  })
  const response = await httpResponse(await h3.toWebHandler(app)(req))
  await Promise.all(pending)
  if (referenceError) throw new Error(`The fixture for ${name} did not resolve a runtime import`, { cause: referenceError })
  return response
}

function authRequest(body: JSONValue, cookie?: string) {
  return { method: 'POST', headers: { origin: site, 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
    body: JSON.stringify(body) }
}

const e2eFixtureToken = 'b'.repeat(36)

function configureNativeAuth(t: Backend) {
  pinNodeRandomBytes()
  vi.mocked(crypto.getRandomValues).mockImplementation(view => {
    if (view === null) throw new Error('Fixture randomness requires an array')
    new Uint8Array(view.buffer, view.byteOffset, view.byteLength).fill(23)
    return view
  })
  vi.stubEnv('SITE_URL', site)
  vi.stubEnv('CONVEX_SITE_URL', issuer)
  vi.stubEnv('CONVEX_CLOUD_URL', 'http://localhost:3210')
  vi.stubEnv('BUDDS_E2E_MODE', 'true')
  vi.stubEnv('BUDDS_E2E_AUTH_TOKEN', e2eFixtureToken)
  t.registerComponent('betterAuth', betterAuthTest.schema, measuredModules(betterAuthTest.modules))
}

export async function prepareConvexHttp(t: Backend, name: string) {
  configureNativeAuth(t)
  if (name.includes('/.well-known/')) return async () => await httpResponse(await t.fetch('/.well-known/openid-configuration'))
  if (name.includes('/learn-m3/billing/bridge')) {
    return async () => await httpResponse(await t.fetch('/learn-m3/billing/bridge', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ operation: 'get_customer_for_checkout' }),
    }))
  }
  if (name.includes('/learn-m3/byok/bridge')) {
    return async () => await httpResponse(await t.fetch('/learn-m3/byok/bridge', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ operation: 'read_active_envelope' }),
    }))
  }
  if (name.includes('/learn-m3/mcp/bridge')) {
    return async () => await httpResponse(await t.fetch('/learn-m3/mcp/bridge', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ operation: 'mcp_rpc' }),
    }))
  }
  if (name.includes('/learn-v2/calendar/webhook')) {
    const owner = t.withIdentity({ tokenIdentifier: userId })
    await owner.mutation(api.users.upsertUser, {})
    await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: userId, enabled: true })
    const calendarConnectionId = await seedCalendarConnection(owner)
    const leaseToken = 'fixture-lease'
    await t.mutation(internal.learnV2CalendarReconciliation.reserveSync, { calendarConnectionId, leaseToken })
    await t.mutation(internal.learnV2CalendarReconciliation.commitWatch, { calendarConnectionId, leaseToken,
      channelId: 'fixture-channel', resourceId: 'fixture-resource', tokenHash: createHash('sha256').update('fixture-notification').digest('hex'),
      expiresAt: Date.now() + 60_000 })
    return async () => await httpResponse(await t.fetch('/learn-v2/calendar/webhook', {
      method: 'POST', headers: { 'x-goog-channel-id': 'fixture-channel', 'x-goog-channel-token': 'fixture-notification',
        'x-goog-resource-id': 'fixture-resource', 'x-goog-message-number': '1', 'x-goog-resource-state': 'exists' },
    }))
  }
  const account = await t.fetch('/api/auth/sign-up/email', authRequest({ email: 'ordinary-registration@parity.invalid', name: 'Parity learner', password }))
  expect(account.status).toBe(200)
  const { user } = await account.json() as { user: { id: string } }
  const cookie = account.headers.getSetCookie().map(value => value.split(';')[0]).join('; ')
  if (name.startsWith('Convex GET')) return async () => {
    const response = await t.fetch('/api/auth/list-sessions', { headers: { origin: site, cookie } })
    expect(response.status).toBe(200)
    return await httpResponse(response)
  }
  const learner = `${issuer}|${user.id}`
  await seedRegistration(t, t.withIdentity({ tokenIdentifier: learner }), learner)
  return async () => {
    const response = await httpResponse(await t.fetch('/api/auth/delete-user', authRequest({ password }, cookie)))
    expect(response).toMatchObject({ status: 200 })
    const job = await t.run(ctx => ctx.db.query('accountDeletionJobs').withIndex('by_userId', q => q.eq('userId', learner)).first())
    if (!job) throw new Error('The registered account deletion hook did not create work')
    let beganLearnCleanup = false
    for (let batch = 0; batch < 96; batch++) {
      const active = await t.run(ctx => ctx.db.query('accountDeletionJobs').withIndex('by_userId', q => q.eq('userId', learner)).first())
      if (!active || active.status !== 'active' || (beganLearnCleanup && active.phase !== 'learnV2')) return response
      if (active.phase === 'learnV2') beganLearnCleanup = true
      await t.mutation(internal.accountDeletion.runDeletionBatch, { userId: learner })
    }
    throw new Error('The account deletion fixture did not drain its bounded batches')
  }
}

export async function snapshotBetterAuth(t: Backend): Promise<TableSnapshot> {
  const reader = components.betterAuth.adapter.findMany
  const models = Object.keys(betterAuthTest.schema.tables) as FunctionArgs<typeof reader>['model'][]
  return Object.fromEntries(await Promise.all(models.map(async model => {
    const result = await t.query(reader, { model, paginationOpts: { numItems: 257, cursor: null } }) as {
      page: ({ _id: string, _creationTime: number } & Record<string, Value>)[], isDone: boolean,
    }
    if (!result.isDone) throw new Error('The auth registration fixture exceeds its snapshot bound')
    return [`betterAuth.${model}`, normalizeDocs(result.page)]
  })))
}
