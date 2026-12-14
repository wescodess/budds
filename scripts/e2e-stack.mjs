import { execFile as execFileCallback } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { buildNuxt, loadNuxt, writeTypes } from 'nuxt/kit'
import { cleanupStack, createStartupOutput, ensureDisposableLearner, forwardChildOutput, redactStartupOutput, spawnOwnedChild, stopChild, waitForConvexReady, waitForPortsClosed } from './e2e-stack-runtime.mjs'

const execFile = promisify(execFileCallback)
const root = process.cwd()
const pnpm = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm'
const backendVersionArgs = process.env.BUDDS_E2E_CONVEX_BACKEND_VERSION ? ['--local-backend-version', process.env.BUDDS_E2E_CONVEX_BACKEND_VERSION] : []
const token = process.env.BUDDS_E2E_AUTH_TOKEN || 'e2e-local-token-please-do-not-use-outside-tests'
const baseUrl = assertLoopbackUrl(process.env.BUDDS_E2E_BASE_URL || 'http://127.0.0.1:3102', 'BUDDS_E2E_BASE_URL')
const realAdaptiveCanvas = process.env.BUDDS_E2E_REAL_ADAPTIVE_CANVAS === 'true'
const syntheticApproval = process.env.BUDDS_E2E_SYNTHETIC_ADAPTIVE_APPROVAL === 'true'
const suiteName = realAdaptiveCanvas ? 'authority' : 'learn'
const SAFE_FUNCTION_NAME_PATTERN = /^[A-Za-z0-9_/-]+:[A-Za-z0-9_]+$/u
const SAFE_HTTP_PATH_PATTERN = /^\/[A-Za-z0-9_./-]+$/u
const ALLOWED_UDF_TYPES = new Set(['Query', 'Mutation', 'Action', 'HttpAction'])
const TIMEOUT_ERROR_PATTERN = /function execution timed out|timed out/iu
const MAX_DIAGNOSTIC_EVENTS = 50_000

if (process.env.NODE_ENV === 'production' || process.env.CONVEX_DEPLOY_KEY || process.env.CF_PAGES_ENVIRONMENT) throw new Error('E2E stack refuses production mode, Cloudflare Pages environments, and Convex deploy keys')
if (process.env.BUDDS_E2E_CONVEX_URL) throw new Error('BUDDS_E2E_CONVEX_URL is unsupported: the runner creates its own disposable local Convex deployment')
if (token.length < 32) throw new Error('BUDDS_E2E_AUTH_TOKEN must contain at least 32 characters')
if (syntheticApproval && !realAdaptiveCanvas) throw new Error('Synthetic Adaptive approval requires the real local Adaptive Canvas journey')
if (syntheticApproval && ['CONVEX_DEPLOYMENT_TOKEN', 'CLOUDFLARE_API_TOKEN', 'CF_API_TOKEN'].some(key => process.env[key])) throw new Error('Synthetic approval refuses deployment credentials')

const inheritedEnv = { ...process.env }
for (const key of ['CONVEX_DEPLOYMENT', 'CONVEX_DEPLOY_KEY', 'CONVEX_DEPLOYMENT_TOKEN', 'CONVEX_URL', 'CONVEX_SITE_URL', 'NUXT_PUBLIC_CONVEX_URL', 'AUTH_PROXY_TARGET_URL']) Reflect.deleteProperty(inheritedEnv, key)

let isolatedRoot
let workspace
let convex
let nuxt
let builder
let cleaned = false
let cleanupPromise
let convexPorts = []
let diagnosticsCollector
let stage = 'creating disposable checkout'
const secrets = new Set([token, ...Object.entries(inheritedEnv).filter(([key]) => /SECRET|TOKEN|KEY|PASSWORD/.test(key)).map(([, value]) => value)])

function sanitizeFunctionIdentifier(identifier, udfType) {
  if (typeof identifier !== 'string') return 'unknown'
  const normalized = identifier.trim().replace(/\.js:/u, ':')
  if (SAFE_FUNCTION_NAME_PATTERN.test(normalized)) return normalized
  if (udfType === 'HttpAction') {
    const pathOnly = normalized.split('?')[0] ?? ''
    if (SAFE_HTTP_PATH_PATTERN.test(pathOnly)) return `http:${pathOnly}`
  }
  return 'unknown'
}

function percentileMs(sortedValues, percentile) {
  if (!sortedValues.length) return 0
  const index = Math.min(sortedValues.length - 1, Math.max(0, Math.ceil((percentile / 100) * sortedValues.length) - 1))
  return sortedValues[index] ?? 0
}

function summarizeBackendEvents(events) {
  const durations = events.map(event => event.executionTimeMs).sort((a, b) => a - b)
  const byUdfType = {}
  const byFunctionMap = new Map()
  let timeoutCount = 0
  let errorCount = 0
  let slowOver500MsCount = 0

  for (const event of events) {
    byUdfType[event.udfType] = (byUdfType[event.udfType] ?? 0) + 1
    if (event.timedOut) timeoutCount += 1
    if (event.failed) errorCount += 1
    if (event.executionTimeMs >= 500) slowOver500MsCount += 1

    const key = `${event.udfType}|${event.functionName}`
    let bucket = byFunctionMap.get(key)
    if (!bucket) {
      bucket = { functionName: event.functionName, udfType: event.udfType, durations: [], timeoutCount: 0, errorCount: 0 }
      byFunctionMap.set(key, bucket)
    }
    bucket.durations.push(event.executionTimeMs)
    if (event.timedOut) bucket.timeoutCount += 1
    if (event.failed) bucket.errorCount += 1
  }

  const byFunction = [...byFunctionMap.values()]
    .map((bucket) => {
      const sorted = [...bucket.durations].sort((a, b) => a - b)
      const total = sorted.reduce((sum, value) => sum + value, 0)
      return {
        functionName: bucket.functionName,
        udfType: bucket.udfType,
        calls: sorted.length,
        timeoutCount: bucket.timeoutCount,
        errorCount: bucket.errorCount,
        p50Ms: percentileMs(sorted, 50),
        p95Ms: percentileMs(sorted, 95),
        maxMs: sorted.at(-1) ?? 0,
        avgMs: sorted.length ? Math.round(total / sorted.length) : 0,
      }
    })
    .sort((a, b) => b.timeoutCount - a.timeoutCount || b.maxMs - a.maxMs || b.calls - a.calls || a.functionName.localeCompare(b.functionName))

  const timedOutFunctions = byFunction
    .filter(entry => entry.timeoutCount > 0)
    .map(entry => ({
      functionName: entry.functionName,
      udfType: entry.udfType,
      count: entry.timeoutCount,
      maxMs: entry.maxMs,
    }))

  return {
    summary: {
      totalCalls: events.length,
      timeoutCount,
      errorCount,
      slowOver500MsCount,
      p50Ms: percentileMs(durations, 50),
      p95Ms: percentileMs(durations, 95),
      maxMs: durations.at(-1) ?? 0,
      byUdfType,
      topSlowestFunctions: byFunction.slice(0, 15),
      timedOutFunctions,
    },
    byFunction,
  }
}

function correlateWorkerWindows(events, workerReport) {
  const tests = Array.isArray(workerReport?.tests) ? workerReport.tests : []
  const byTest = tests.map((testWindow) => {
    const start = Number(testWindow.startedAtMs) || 0
    const end = Number(testWindow.endedAtMs) || start
    const overlappingWorkers = new Set()
    for (const candidate of tests) {
      const cStart = Number(candidate.startedAtMs) || 0
      const cEnd = Number(candidate.endedAtMs) || cStart
      if (cStart <= end && cEnd >= start) overlappingWorkers.add(candidate.workerIndex)
    }
    const matchingEvents = events.filter(event => event.timestampMs >= start - 100 && event.timestampMs <= end + 100)
    const { summary } = summarizeBackendEvents(matchingEvents)
    return {
      testFile: testWindow.testFile,
      testTitle: testWindow.testTitle,
      workerIndex: testWindow.workerIndex,
      retry: testWindow.retry,
      status: testWindow.status,
      durationMs: testWindow.durationMs,
      maxConcurrentWorkers: overlappingWorkers.size || 1,
      overlappingBackend: {
        calls: summary.totalCalls,
        timeoutCount: summary.timeoutCount,
        errorCount: summary.errorCount,
        slowOver500MsCount: summary.slowOver500MsCount,
        p50Ms: summary.p50Ms,
        p95Ms: summary.p95Ms,
        maxMs: summary.maxMs,
        timedOutFunctions: summary.timedOutFunctions,
      },
      ...(testWindow.browserConvex ? { browserConvex: testWindow.browserConvex } : {}),
    }
  })

  const byWorkerMap = new Map()
  for (const item of byTest) {
    let worker = byWorkerMap.get(item.workerIndex)
    if (!worker) {
      worker = {
        workerIndex: item.workerIndex,
        testRuns: 0,
        passed: 0,
        failed: 0,
        timedOut: 0,
        maxConcurrentWorkers: 1,
        overlappingBackendCalls: 0,
        overlappingBackendTimeouts: 0,
        overlappingBackendErrors: 0,
        maxOverlappingBackendMs: 0,
        browserConvexCalls: 0,
        browserConvexTimeouts: 0,
        browserConvexErrors: 0,
        maxBrowserConvexMs: 0,
      }
      byWorkerMap.set(item.workerIndex, worker)
    }
    worker.testRuns += 1
    if (item.status === 'passed') worker.passed += 1
    else if (item.status === 'timedOut') worker.timedOut += 1
    else if (item.status !== 'skipped') worker.failed += 1
    worker.maxConcurrentWorkers = Math.max(worker.maxConcurrentWorkers, item.maxConcurrentWorkers)
    worker.overlappingBackendCalls += item.overlappingBackend.calls
    worker.overlappingBackendTimeouts += item.overlappingBackend.timeoutCount
    worker.overlappingBackendErrors += item.overlappingBackend.errorCount
    worker.maxOverlappingBackendMs = Math.max(worker.maxOverlappingBackendMs, item.overlappingBackend.maxMs)
    if (item.browserConvex) {
      worker.browserConvexCalls += item.browserConvex.totalCalls
      worker.browserConvexTimeouts += item.browserConvex.timeoutCount
      worker.browserConvexErrors += item.browserConvex.errorCount
      worker.maxBrowserConvexMs = Math.max(worker.maxBrowserConvexMs, item.browserConvex.maxMs)
    }
  }

  return {
    configuredWorkers: typeof workerReport?.configuredWorkers === 'number' ? workerReport.configuredWorkers : null,
    playwrightStatus: typeof workerReport?.status === 'string' ? workerReport.status : null,
    totalWallDurationMs: typeof workerReport?.totalWallDurationMs === 'number' ? workerReport.totalWallDurationMs : null,
    byWorker: [...byWorkerMap.values()].sort((a, b) => a.workerIndex - b.workerIndex),
    byTest,
  }
}

function startLocalConvexDiagnostics(convexUrl, adminKey, localBackendVersion) {
  if (!adminKey) return undefined
  const events = []
  let cursor = 0
  let inFlight = null
  let stopped = false
  let pollErrors = 0
  let truncated = false
  let lastWrittenEventCount = -1
  let lastWriteAtMs = 0

  const resolveBackendVersion = () => {
    for (const candidate of [process.env.BUDDS_E2E_CONVEX_BACKEND_VERSION, localBackendVersion]) {
      if (typeof candidate === 'string' && /^[A-Za-z0-9._-]+$/u.test(candidate)) return candidate
    }
    return null
  }

  const writeSnapshot = async (final) => {
    const workerWindowsPath = process.env.BUDDS_E2E_WORKER_WINDOWS_FILE || join(root, 'test-results', suiteName, 'worker-test-windows.json')
    const diagnosticsPath = process.env.BUDDS_E2E_DIAGNOSTICS_FILE || join(root, 'test-results', suiteName, 'local-convex-diagnostics.json')
    let workerReport = null
    try {
      workerReport = JSON.parse(await readFile(workerWindowsPath, 'utf8'))
    }
    catch {
      // Optional reporter window artifact may be absent mid-run or if tests exited early.
    }

    const { summary, byFunction } = summarizeBackendEvents(events)
    const correlation = correlateWorkerWindows(events, workerReport)
    const report = {
      schemaVersion: 'budds.e2e-local-convex-diagnostics.v1',
      suite: suiteName,
      generatedAt: new Date().toISOString(),
      final,
      backendVersion: resolveBackendVersion(),
      pollErrors,
      truncated,
      configuredWorkers: correlation.configuredWorkers,
      playwrightStatus: correlation.playwrightStatus,
      totalWallDurationMs: correlation.totalWallDurationMs,
      summary,
      byWorker: correlation.byWorker,
      byTest: correlation.byTest,
      byFunction,
    }

    await mkdir(dirname(diagnosticsPath), { recursive: true })
    await writeFile(diagnosticsPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8')
    lastWrittenEventCount = events.length
    lastWriteAtMs = Date.now()
    if (final) {
      const workerLabel = correlation.configuredWorkers ? ` workers=${correlation.configuredWorkers}` : ''
      console.log(`E2E local Convex diagnostics (${suiteName}${workerLabel}): ${summary.totalCalls} calls, ${summary.timeoutCount} timeouts, ${summary.errorCount} errors, p50 ${summary.p50Ms}ms, p95 ${summary.p95Ms}ms, max ${summary.maxMs}ms`)
    }
  }

  const pollOnce = async (timeoutMs = 3500) => {
    if (inFlight) return inFlight
    inFlight = (async () => {
      try {
        const response = await fetch(`${convexUrl}/api/stream_function_logs?cursor=${encodeURIComponent(String(cursor))}`, {
          method: 'GET',
          headers: { Authorization: `Convex ${adminKey}` },
          signal: AbortSignal.timeout(timeoutMs),
        })
        if (!response.ok) {
          pollErrors += 1
          return
        }
        const payload = await response.json()
        if (typeof payload?.newCursor === 'number' && Number.isFinite(payload.newCursor)) cursor = payload.newCursor
        const entries = Array.isArray(payload?.entries) ? payload.entries : []
        for (const entry of entries) {
          if (!entry || typeof entry !== 'object') continue
          const failed = Boolean(entry.error)
          const hasExecution = entry.kind === 'Completion' || typeof entry.executionTime === 'number'
          if (!hasExecution && !failed) continue
          if (events.length >= MAX_DIAGNOSTIC_EVENTS) {
            truncated = true
            continue
          }
          const udfType = ALLOWED_UDF_TYPES.has(entry.udfType) ? entry.udfType : 'Unknown'
          const executionTimeMs = typeof entry.executionTime === 'number' && Number.isFinite(entry.executionTime)
            ? Math.max(0, Math.round(entry.executionTime * 1000))
            : 0
          const timestampMs = typeof entry.timestamp === 'number' && Number.isFinite(entry.timestamp)
            ? Math.round(entry.timestamp * 1000)
            : Date.now()
          const timedOut = typeof entry.error === 'string' && TIMEOUT_ERROR_PATTERN.test(entry.error)
          events.push({
            timestampMs,
            functionName: sanitizeFunctionIdentifier(entry.identifier, udfType),
            udfType,
            executionTimeMs,
            timedOut,
            failed,
          })
        }
        if (!stopped && events.length !== lastWrittenEventCount && Date.now() - lastWriteAtMs >= 5000) {
          await writeSnapshot(false).catch(() => {})
        }
      }
      catch (error) {
        // stream_function_logs long-polls when idle; timeout aborts are normal.
        const name = error instanceof Error ? error.name : ''
        if (name !== 'TimeoutError' && name !== 'AbortError') pollErrors += 1
      }
      finally {
        inFlight = null
      }
    })()
    return inFlight
  }

  const timer = setInterval(() => {
    if (!stopped) void pollOnce(3500)
  }, 500)
  timer.unref?.()
  void pollOnce(3500)

  return {
    async flushAndWrite() {
      if (stopped) return
      stopped = true
      clearInterval(timer)
      await pollOnce(1500)
      await writeSnapshot(true)
    },
  }
}

async function run(label, command, args, options) {
  stage = label
  const output = createStartupOutput(secrets)
  try {
    return await new Promise((resolve, reject) => {
      const child = execFileCallback(command, args, options, (error, stdout, stderr) => {
        output.finish()
        if (error) reject(error)
        else resolve({ stdout, stderr })
      })
      for (const stream of ['stdout', 'stderr']) child[stream]?.on('data', chunk => output.write(stream, chunk))
    })
  } catch (error) {
    output.finish()
    const details = output.diagnostics || redactStartupOutput(error.message, secrets)
    throw new Error(`${label} failed (exit ${error.code ?? 'unknown'}):\n${details}`, { cause: error })
  }
}

function cleanup() {
  if (cleanupPromise) return cleanupPromise
  cleaned = true
  cleanupPromise = (async () => {
    if (diagnosticsCollector) {
      try { await diagnosticsCollector.flushAndWrite() }
      catch (error) { console.error(`E2E diagnostics flush failed: ${redactStartupOutput(error instanceof Error ? error.message : error, secrets)}`) }
    }
    const errors = await cleanupStack({
      server: nuxt, backend: convex, ports: convexPorts, builder,
      removeWorktree: isolatedRoot ? () => execFile('git', ['worktree', 'remove', '--force', isolatedRoot], { cwd: root }) : undefined,
      removeWorkspace: workspace ? () => rm(workspace, { recursive: true, force: true }) : undefined,
    })
    for (const { label, error } of errors) console.error(`E2E cleanup failed while ${label}: ${redactStartupOutput(error.message, secrets)}`)
    return errors.length
  })()
  return cleanupPromise
}

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => { void cleanup().finally(() => process.exit(signal === 'SIGINT' ? 130 : 143)) })
}

function parseEnv(contents, name) {
  const match = contents.match(new RegExp(`^${name}=([^\\r\\n]+)$`, 'm'))
  return match?.[1]?.trim() || null
}

function assertLoopbackUrl(value, label) {
  let url
  try { url = new URL(value) } catch { throw new Error(`${label} is not a valid URL`) }
  if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(url.hostname)) throw new Error(`${label} must be an HTTP loopback URL`)
  return url.toString().replace(/\/$/u, '')
}

async function waitForLocalConvex(worktree) {
  const deadline = Date.now() + 120_000
  const envFile = join(worktree, '.env.local')
  while (Date.now() < deadline) {
    const contents = await readFile(envFile, 'utf8').catch(() => '')
    const url = parseEnv(contents, 'VITE_CONVEX_URL')
    if (url) {
      const localUrl = assertLoopbackUrl(url, 'Convex local deployment URL')
      if (await fetch(`${localUrl}/instance_name`, { signal: AbortSignal.timeout(1000) }).then(response => response.ok).catch(() => false)) return localUrl
    }
    if (convex?.commandExited || convex?.exitCode !== null || convex?.signalCode !== null) throw new Error('Local Convex exited before becoming ready')
    await new Promise(resolve => setTimeout(resolve, 250))
  }
  throw new Error('Timed out waiting for the disposable local Convex deployment')
}

function startConvex(worktree) {
  stage = 'starting disposable Convex'
  convex = spawnOwnedChild(pnpm, ['exec', 'convex', 'dev', ...backendVersionArgs, '--typecheck', 'disable', '--codegen', 'disable', '--tail-logs', 'disable'], {
    cwd: worktree,
    env: { ...inheritedEnv, CONVEX_AGENT_MODE: 'anonymous' },
  })
  return waitForConvexReady(convex, secrets, (stream, text) => process[stream].write(text))
}

async function main() {
  workspace = await mkdtemp(join(tmpdir(), 'budds-learn-v2-e2e-'))
  isolatedRoot = join(workspace, 'app')
  await run('creating disposable checkout', 'git', ['worktree', 'add', '--detach', isolatedRoot, 'HEAD'], { cwd: root })
  await symlink(join(root, 'node_modules'), join(isolatedRoot, 'node_modules'), 'dir')

  await run('initializing disposable Convex', pnpm, ['exec', 'convex', 'dev', ...backendVersionArgs, '--once', '--typecheck', 'disable', '--codegen', 'disable', '--tail-logs', 'disable'], {
    cwd: isolatedRoot,
    env: { ...inheritedEnv, CONVEX_AGENT_MODE: 'anonymous' },
    maxBuffer: 8 * 1024 * 1024,
  })
  const convexUrl = assertLoopbackUrl(parseEnv(await readFile(join(isolatedRoot, '.env.local'), 'utf8'), 'VITE_CONVEX_URL'), 'Convex local deployment URL')
  const localConfig = JSON.parse(await readFile(join(isolatedRoot, '.convex/local/default/config.json'), 'utf8'))
  convexPorts = [localConfig.ports.cloud, localConfig.ports.site]
  if (localConfig.adminKey) secrets.add(localConfig.adminKey)
  const convexSiteUrl = assertLoopbackUrl(`http://127.0.0.1:${localConfig.ports.site}`, 'Convex local site URL')
  const functionEnv = join(isolatedRoot, '.env.learn-v2-e2e-functions')
  await writeFile(functionEnv, [
    'NODE_ENV=test',
    'BUDDS_E2E_MODE=true',
    `BUDDS_E2E_AUTH_TOKEN=${token}`,
    'LEARN_V2_ENABLED=true',
    'LEARN_V2_BLUEPRINT_PROVIDER_ENABLED=true',
    'LEARN_V2_BLUEPRINT_MODEL=budds-e2e-fixture.v1',
    'LEARN_V2_SESSION_CONTENT_PROVIDER_ENABLED=true',
    'LEARN_V2_SESSION_CONTENT_MODEL=budds-e2e-fixture.v1',
    'LEARN_V2_CALIBRATION_MODEL=budds-e2e-fixture.v1',
    'LEARN_V2_MASTERY_MODEL=budds-e2e-fixture.v1',
    ...(syntheticApproval ? ['BUDDS_E2E_SYNTHETIC_ADAPTIVE_APPROVAL=true', 'LEARN_ADAPTIVE_V2_PILOT_MANIFEST=adaptive-v2-pilot.v1'] : []),
    `SITE_URL=${baseUrl}`,
    `NUXT_PUBLIC_SITE_URL=${baseUrl}`,
    `CONVEX_SITE_URL=${convexSiteUrl}`,
    '',
  ].join('\n'))
  await run('configuring disposable Convex', pnpm, ['exec', 'convex', 'env', 'set', '--from-file', functionEnv, '--force'], { cwd: isolatedRoot, env: { ...inheritedEnv, CONVEX_AGENT_MODE: 'anonymous' } })
  const learner = syntheticApproval ? JSON.parse(await readFile(join(root, 'e2e/fixtures/adaptive-v2-learner.json'), 'utf8')) : undefined
  if (learner) secrets.add(learner.password)
  await startConvex(isolatedRoot)
  await waitForLocalConvex(isolatedRoot)
  if (syntheticApproval) {
    stage = 'authenticating disposable learner'
    const subject = await ensureDisposableLearner(convexSiteUrl, baseUrl, learner)
    const learnerHash = `sha256:${createHash('sha256').update(JSON.stringify(['adaptive-v2-pilot-cohort.v1', `${convexSiteUrl}|${subject}`])).digest('hex')}`
    stage = 'stopping disposable Convex for synthetic approval'
    await stopChild(convex)
    await waitForPortsClosed(convexPorts)
    const result = await run('configuring synthetic approval', process.execPath, [join(root, 'scripts/configure-e2e-synthetic-pilot.mjs'), '--root', isolatedRoot, '--app-url', baseUrl, '--convex-url', convexUrl, '--learner-hash', learnerHash], {
      cwd: root, env: { ...inheritedEnv, NODE_ENV: 'test', BUDDS_E2E_MODE: 'true', BUDDS_E2E_SYNTHETIC_ADAPTIVE_APPROVAL: 'true' },
    })
    const artifact = JSON.parse(result.stdout)
    console.log(`Disposable synthetic Adaptive approval: ${artifact.label}; actual provider cost $0; expires ${artifact.endsAt}`)
    await startConvex(isolatedRoot)
    await waitForLocalConvex(isolatedRoot)
  }
  diagnosticsCollector = startLocalConvexDiagnostics(convexUrl, localConfig.adminKey, localConfig.backendVersion)

  stage = 'building Nuxt'
  const appEnv = { ...inheritedEnv, NODE_ENV: 'test', BUDDS_E2E_MODE: 'true', BUDDS_E2E_BASE_URL: baseUrl, BUDDS_E2E_AUTH_TOKEN: token, LEARN_V2_ENABLED: 'true', CONVEX_URL: convexUrl, NUXT_PUBLIC_CONVEX_URL: convexUrl, AUTH_PROXY_TARGET_URL: convexSiteUrl, CONVEX_SITE_URL: convexSiteUrl, NUXT_PUBLIC_SITE_URL: baseUrl, SITE_URL: baseUrl }
  Object.assign(process.env, appEnv)
  const outputDir = join(workspace, 'output')
  // Build the real entry and lazy routes before exposing HTTP readiness. A dev
  // optimizer can discover imports mid-hydration and invalidate loaded modules.
  // The programmatic build preserves NODE_ENV=test for disposable E2E admission;
  // dev:false still bundles the client and SSR instead of running a Vite server.
  builder = await loadNuxt({
    cwd: root,
    dev: false,
    dotenv: false,
    overrides: {
      extends: [realAdaptiveCanvas ? './e2e/authority-layer' : './e2e/canvas-layer'],
      nitro: { preset: 'node-server', output: { dir: outputDir } },
    },
  })
  // Match the CLI's preparation step and use the project's .nuxt directory:
  // tsconfig.json and server/tsconfig.json extend generated files there.
  await writeTypes(builder)
  await buildNuxt(builder)
  const built = builder
  builder = undefined
  await built.close()
  const port = new URL(baseUrl).port || '3102'
  const serverEnv = { ...appEnv, HOST: '127.0.0.1', PORT: port, NITRO_HOST: '127.0.0.1', NITRO_PORT: port }
  // Nitro's own endpoint settings take precedence over HOST and PORT.
  for (const key of ['NITRO_UNIX_SOCKET', 'NITRO_SSL_CERT', 'NITRO_SSL_KEY']) Reflect.deleteProperty(serverEnv, key)
  stage = 'starting built Nuxt'
  nuxt = spawnOwnedChild(process.execPath, [join(outputDir, 'server/index.mjs')], {
    cwd: root,
    env: serverEnv,
  })
  forwardChildOutput(nuxt, secrets, (stream, text) => process[stream].write(text))
  nuxt.once('error', error => { console.error(`Nuxt failed to start: ${redactStartupOutput(error.message, secrets)}`); void cleanup().finally(() => process.exit(1)) })
  nuxt.once('commandExit', code => { if (!cleaned) void cleanup().then(errors => process.exit(errors ? 1 : (code ?? 1))) })
  nuxt.once('close', () => { if (!cleaned) void cleanup().finally(() => process.exit(1)) })
}

main().catch(async (error) => {
  console.error(`E2E stack failed while ${stage}: ${redactStartupOutput(error instanceof Error ? error.message : error, secrets)}`)
  await cleanup()
  process.exit(1)
})
