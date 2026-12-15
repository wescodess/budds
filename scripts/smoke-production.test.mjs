import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { after, describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { verifyWorkerBuildArtifacts } from './smoke-production.mjs'

const fakePnpm = `#!/usr/bin/env node
const { createServer } = require('node:http')
const port = Number(process.argv[process.argv.indexOf('--port') + 1])
const html = '<div id="__nuxt"><button aria-busy="false"></button><a href="/terms"></a></div>'
const scenario = process.env.FAKE_WRANGLER_SCENARIO
const ready = () => console.log('[wrangler:info] Ready on http://127.0.0.1:' + port)
let loaded = false
const held = []
function answer(request, response) {
  if (scenario !== 'missing-redirect' && request.url.startsWith('/app/learn/thread/')) {
    response.writeHead(302, { location: request.url.replace('/app/learn/thread/', '/app/learn/void/'), 'cache-control': 'no-store' })
    response.end()
    return
  }
  response.writeHead(200, { 'content-type': 'text/html' })
  response.end(html)
}
createServer((request, response) => {
  if (scenario === 'hung') return
  if (loaded) answer(request, response)
  else held.push(() => answer(request, response))
}).listen(port, '127.0.0.1', () => {
  console.log('fake wrangler booted')
  if (scenario === 'hung') ready()
  if (scenario === 'missing-ready') {
    loaded = true
    held.splice(0).forEach(release => release())
  }
  if (scenario === 'missing-redirect') {
    loaded = true
    ready()
  }
  if (scenario === 'slow-start') {
    setTimeout(() => {
      loaded = true
      ready()
      held.splice(0).forEach(release => release())
    }, 16_000)
  }
})
`

function createValidWorkerDist(targetDist) {
  mkdirSync(join(targetDist, '_worker.js/chunks/nitro'), { recursive: true })
  mkdirSync(join(targetDist, '_worker.js/chunks/routes/.well-known'), { recursive: true })
  mkdirSync(join(targetDist, '_worker.js/chunks/routes/api/mcp/oauth'), { recursive: true })
  writeFileSync(
    join(targetDist, '_worker.js/index.js'),
    'export { default } from "./chunks/nitro/nitro.mjs";\n',
  )
  writeFileSync(
    join(targetDist, '_worker.js/chunks/nitro/nitro.mjs'),
    [
      'const lazyHandlers = {',
      '  authServer: () => import("../routes/.well-known/oauth-authorization-server.get.mjs"),',
      '  protectedResource: () => import("../routes/.well-known/oauth-protected-resource.get.mjs"),',
      '  authorizeGet: () => import("../routes/api/mcp/oauth/authorize.get.mjs"),',
      '};',
      'export default lazyHandlers;',
    ].join('\n'),
  )
  writeFileSync(join(targetDist, '_worker.js/chunks/routes/.well-known/oauth-authorization-server.get.mjs'), 'export default () => ({})\n')
  writeFileSync(join(targetDist, '_worker.js/chunks/routes/.well-known/oauth-protected-resource.get.mjs'), 'export default () => ({})\n')
  writeFileSync(join(targetDist, '_worker.js/chunks/routes/api/mcp/oauth/authorize.get.mjs'), 'export default () => ({})\n')
}

const root = mkdtempSync(join(tmpdir(), 'budds-smoke-fixture-'))
const bin = join(root, 'bin')
const dist = join(root, 'dist')
mkdirSync(bin)
createValidWorkerDist(dist)
writeFileSync(join(bin, 'pnpm'), fakePnpm)
chmodSync(join(bin, 'pnpm'), 0o755)
after(() => rmSync(root, { recursive: true, force: true }))

async function smoke(scenario, env = {}, targetDist = dist) {
  const startedAt = Date.now()
  const child = spawn(process.execPath, [fileURLToPath(new URL('./smoke-production.mjs', import.meta.url)), targetDist], {
    env: { ...process.env, ...env, FAKE_WRANGLER_SCENARIO: scenario, PATH: `${bin}${delimiter}${process.env.PATH}` },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let stdout = ''
  let stderr = ''
  child.stdout.on('data', (chunk) => { stdout += chunk })
  child.stderr.on('data', (chunk) => { stderr += chunk })
  const [status] = await once(child, 'close')
  return { status, stdout, stderr, elapsed: Date.now() - startedAt }
}

describe('production smoke startup & build artifact integrity', { concurrency: true }, () => {
  test('verifies all lazy _worker.js chunks including .well-known discovery modules exist on disk', async () => {
    const result = await verifyWorkerBuildArtifacts(dist)
    assert.equal(result.moduleCount, 5)
    assert.equal(result.checkedReferences, 4)
  })

  test('fails closed before starting Wrangler when a .well-known discovery chunk is missing from dist/', async () => {
    const brokenDist = mkdtempSync(join(tmpdir(), 'budds-smoke-broken-wellknown-'))
    try {
      createValidWorkerDist(brokenDist)
      unlinkSync(join(brokenDist, '_worker.js/chunks/routes/.well-known/oauth-authorization-server.get.mjs'))
      const result = await smoke('missing-redirect', {}, brokenDist)
      assert.equal(result.status, 1)
      assert.match(result.stderr, /oauth-authorization-server\.get\.mjs/)
      assert.doesNotMatch(result.stderr, /fake wrangler booted/)
    }
    finally {
      rmSync(brokenDist, { recursive: true, force: true })
    }
  })

  test('fails closed when another lazy route chunk referenced by _worker.js is missing', async () => {
    const brokenDist = mkdtempSync(join(tmpdir(), 'budds-smoke-broken-route-'))
    try {
      createValidWorkerDist(brokenDist)
      unlinkSync(join(brokenDist, '_worker.js/chunks/routes/api/mcp/oauth/authorize.get.mjs'))
      await assert.rejects(
        () => verifyWorkerBuildArtifacts(brokenDist),
        /authorize\.get\.mjs/,
      )
    }
    finally {
      rmSync(brokenDist, { recursive: true, force: true })
    }
  })

  test('a worker that loads after the request limit still passes', async () => {
    const result = await smoke('slow-start')
    assert.equal(result.status, 0, result.stderr)
    assert.ok(result.elapsed >= 16_000, `elapsed ${result.elapsed}`)
    assert.match(result.stdout, /Production artifact integrity passed/)
    assert.match(result.stdout, /Production SSR passed: \/login/)
    assert.match(result.stdout, /Production SSR passed: \/privacy/)
    assert.match(result.stdout, /Production redirect passed: legacy adaptive entry HTTP 302 no-store/)
  })

  test('a legacy adaptive entry without the canonical redirect fails', async () => {
    const result = await smoke('missing-redirect')
    assert.equal(result.status, 1)
    assert.match(result.stderr, /expected HTTP 302 no-store to the canonical Void, got HTTP 200 location null/)
  })

  test('a hung renderer fails at the request limit as a hang', async () => {
    const result = await smoke('hung')
    assert.equal(result.status, 1)
    assert.match(result.stderr, /\/login: renderer hung: no complete response within 15s after Wrangler reported ready/)
    assert.ok(result.elapsed < 30_000, `elapsed ${result.elapsed}`)
  })

  test('a missing ready line fails at the deadline with labelled output', async () => {
    const result = await smoke('missing-ready', { SMOKE_STARTUP_TIMEOUT_MS: '1500' })
    assert.equal(result.status, 1)
    assert.match(result.stderr, /Wrangler did not print "Ready on" within 1\.5s/)
    assert.match(result.stderr, /--- Captured Wrangler output ---\nfake wrangler booted\n/)
    assert.ok(result.elapsed < 15_000, `elapsed ${result.elapsed}`)
  })
})
