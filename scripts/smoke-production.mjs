import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { access, mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, extname, join, relative, resolve, sep } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

const WORKER_MODULE_EXTENSIONS = new Set(['.js', '.mjs', '.cjs'])
const DYNAMIC_IMPORT_RE = /\bimport\s*\(\s*(['"])(\.\.?\/[^'"\r\n]+?\.(?:mjs|js|cjs))\1\s*\)/gu
const STATIC_IMPORT_RE = /\b(?:from|import)\s*(['"])(\.\.?\/[^'"\r\n]+?\.(?:mjs|js|cjs))\1/gu

export const REQUIRED_DISCOVERY_CHUNK_SUFFIXES = Object.freeze([
  '.well-known/oauth-authorization-server.get.mjs',
  '.well-known/oauth-protected-resource.get.mjs',
])

function toPosixPath(value) {
  return value.split(sep).join('/')
}

async function collectWorkerModuleFiles(directory) {
  const files = []
  async function walk(currentDir) {
    const entries = await readdir(currentDir, { withFileTypes: true })
    for (const entry of entries) {
      const fullPath = join(currentDir, entry.name)
      if (entry.isDirectory()) {
        await walk(fullPath)
      }
      else if (entry.isFile() && WORKER_MODULE_EXTENSIONS.has(extname(entry.name))) {
        files.push(fullPath)
      }
    }
  }
  await walk(directory)
  return files.sort()
}

export async function verifyWorkerBuildArtifacts(directory) {
  const distDir = resolve(directory)
  const workerDir = join(distDir, '_worker.js')
  const workerEntry = join(workerDir, 'index.js')
  await access(workerEntry)

  const moduleFiles = await collectWorkerModuleFiles(workerDir)
  const missingReferences = []
  const referencedFiles = new Set()
  let checkedReferences = 0

  for (const filePath of moduleFiles) {
    const source = await readFile(filePath, 'utf8')
    const specifiers = new Set()
    for (const regex of [DYNAMIC_IMPORT_RE, STATIC_IMPORT_RE]) {
      regex.lastIndex = 0
      let match = regex.exec(source)
      while (match !== null) {
        specifiers.add(match[2])
        match = regex.exec(source)
      }
    }

    for (const specifier of specifiers) {
      checkedReferences += 1
      const resolvedTarget = resolve(dirname(filePath), specifier)
      const relToWorker = relative(workerDir, resolvedTarget)
      if (relToWorker.startsWith('..') || relToWorker === '') {
        missingReferences.push(`${specifier} escapes _worker.js (referenced from ${toPosixPath(relative(distDir, filePath))})`)
        continue
      }
      referencedFiles.add(toPosixPath(relToWorker))
      try {
        await access(resolvedTarget)
      }
      catch {
        missingReferences.push(
          `${toPosixPath(relative(distDir, resolvedTarget))} (referenced from ${toPosixPath(relative(distDir, filePath))})`,
        )
      }
    }
  }

  const discoveredRelativePaths = moduleFiles.map(filePath => toPosixPath(relative(workerDir, filePath)))
  for (const requiredSuffix of REQUIRED_DISCOVERY_CHUNK_SUFFIXES) {
    const existsOnDisk = discoveredRelativePaths.some(relPath => relPath.endsWith(`/${requiredSuffix}`) || relPath === requiredSuffix)
    if (!existsOnDisk) {
      missingReferences.push(`missing required discovery chunk ending with ${requiredSuffix} inside _worker.js/`)
    }
    const isReferenced = [...referencedFiles].some(relPath => relPath.endsWith(`/${requiredSuffix}`) || relPath === requiredSuffix)
    if (!isReferenced) {
      missingReferences.push(`required discovery chunk ending with ${requiredSuffix} is not referenced by _worker.js/`)
    }
  }

  if (missingReferences.length > 0) {
    throw new Error(
      `Production build artifact integrity check failed in ${distDir}:\n- ${missingReferences.join('\n- ')}`,
    )
  }

  return {
    moduleCount: moduleFiles.length,
    checkedReferences,
  }
}

async function runProductionSmoke() {
  const directory = resolve(process.argv[2] || 'dist')
  const startupTimeout = Number(process.env.SMOKE_STARTUP_TIMEOUT_MS) || 180_000
  const integrity = await verifyWorkerBuildArtifacts(directory)
  console.log(
    `Production artifact integrity passed: ${integrity.moduleCount} worker modules, ${integrity.checkedReferences} chunk references verified (including .well-known OAuth discovery modules).`,
  )
  const temporaryDirectory = await mkdtemp(join(tmpdir(), 'budds-production-smoke-'))
  const socket = createServer()
  socket.listen(0, '127.0.0.1')
  await once(socket, 'listening')
  const port = socket.address().port
  await new Promise(resolveClose => socket.close(resolveClose))

  // Use the deploy script's pinned Wrangler, without a second application build.
  // An empty working directory prevents loading local .env/.dev.vars or bindings.
  const args = [
    '--package=wrangler@4.157.0', 'dlx', 'wrangler', 'pages', 'dev', directory,
    '--ip', '127.0.0.1', '--port', String(port), '--inspector-port', '0',
    '--compatibility-date', '2025-01-01', '--compatibility-flags', 'nodejs_compat',
  ]
  for (const name of ['CONVEX_URL', 'NUXT_PUBLIC_CONVEX_URL', 'NUXT_PUBLIC_SITE_URL', 'NUXT_BETTER_AUTH_SECRET', 'GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET']) {
    if (process.env[name]) args.push('--binding', `${name}=${process.env[name]}`)
  }
  const server = spawn('pnpm', args, {
    cwd: temporaryDirectory,
    env: { ...process.env, CI: 'true', WRANGLER_SEND_METRICS: 'false' },
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const closed = new Promise(resolveClose => server.once('close', resolveClose))
  let output = ''
  let ready = false
  let startupError
  server.on('error', error => { startupError = error })
  for (const stream of [server.stdout, server.stderr]) {
    stream.on('data', (chunk) => {
      output = (output + chunk.toString()).slice(-32_000)
      ready ||= /\bReady on\b/.test(output)
    })
  }

  function stop(signal = 'SIGTERM') {
    if (server.pid) {
      try { process.kill(-server.pid, signal) } catch (error) {
        if (error.code !== 'ESRCH') throw error
      }
    }
  }
  async function shutdown() {
    stop()
    if (await Promise.race([closed.then(() => true), delay(5_000, false, { ref: false })])) return
    stop('SIGKILL')
    if (!await Promise.race([closed.then(() => true), delay(5_000, false, { ref: false })])) {
      server.stdout.destroy()
      server.stderr.destroy()
      throw new Error('Pages preview did not close after SIGKILL')
    }
  }
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.once(signal, async () => {
      try { await shutdown() } finally { process.exit(signal === 'SIGINT' ? 130 : 143) }
    })
  }

  async function render(pathname) {
    try {
      const page = await fetch(`http://127.0.0.1:${port}${pathname}`, { redirect: 'manual', signal: AbortSignal.timeout(15_000) })
      return { page, html: await page.text() }
    } catch (error) {
      const failure = error.name === 'TimeoutError' ? 'renderer hung: no complete response within 15s' : 'request failed'
      throw new Error(`${pathname}: ${failure} after Wrangler reported ready`, { cause: error })
    }
  }

  try {
    // Wrangler's proxy accepts connections and holds requests until the worker has loaded.
    const deadline = Date.now() + startupTimeout
    while (!ready) {
      if (startupError) throw startupError
      if (server.exitCode !== null || server.signalCode !== null) throw new Error('Pages preview exited before readiness')
      if (Date.now() >= deadline) throw new Error(`Wrangler did not print "Ready on" within ${startupTimeout / 1000}s; see the captured output above, its startup wording may have changed`)
      await delay(100)
    }

    for (const [pathname, marker] of [['/login', /<button\b[^>]*\baria-busy="false"/], ['/privacy', /<a\b[^>]*\bhref="\/terms"/]]) {
      const { page, html } = await render(pathname)
      const ssrBody = html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
      if (page.status !== 200 || !page.headers.get('content-type')?.includes('text/html') || !/<div\b[^>]*\bid="__nuxt"[^>]*>/.test(ssrBody) || !marker.test(ssrBody)) {
        throw new Error(`${pathname}: expected Nuxt SSR HTML containing ${marker}, got HTTP ${page.status}\n${html.slice(0, 1000)}`)
      }
      console.log(`Production SSR passed: ${pathname} HTTP 200, rendered page attributes.`)
    }
    const legacyVoid = '/app/learn/thread/k57legacy%2Fthread?activity=a&empty=&repeat=1&repeat=2&q=a%2Fb%3F%26'
    const { page: redirect } = await render(legacyVoid)
    const location = redirect.headers.get('location')
    if (redirect.status !== 302 || redirect.headers.get('cache-control') !== 'no-store' || location !== legacyVoid.replace('/app/learn/thread/', '/app/learn/void/')) {
      throw new Error(`${legacyVoid}: expected HTTP 302 no-store to the canonical Void, got HTTP ${redirect.status} location ${location}`)
    }
    console.log('Production redirect passed: legacy adaptive entry HTTP 302 no-store to the canonical Void.')
    if (/Cannot read properties of null \(reading ['"]ce['"]\)/.test(output)) {
      throw new Error('Vue rendering-state failure in production preview output')
    }
  } catch (error) {
    console.error(`--- Captured Wrangler output ---\n${output}\n--- End captured Wrangler output ---`)
    throw error
  } finally {
    try { await shutdown() } finally { await rm(temporaryDirectory, { recursive: true, force: true }) }
  }
}

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
  await runProductionSmoke()
}
