import { execFileSync, spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { assertCapturedArtifact, canonicalJson, goldenFromCapture, selectEffortsForCheck } from './compare.ts'

const harness = 'tests/capability-off-parity'
const defaultRoot = resolve(import.meta.dirname, '../..')

function run(executable, args, cwd, env) {
  const result = spawnSync(executable, args, { cwd, env, stdio: 'inherit' })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(`${executable} parity command exited with ${result.status ?? result.signal}`)
}

function hasAnyFile(dir) {
  if (!existsSync(dir)) return false
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (hasAnyFile(join(dir, entry.name))) return true
    } else {
      return true
    }
  }
  return false
}

export function listExistingEfforts(root = defaultRoot) {
  const effortsDir = join(root, harness, 'efforts')
  if (!existsSync(effortsDir)) return []
  return readdirSync(effortsDir, { withFileTypes: true })
    .filter(entry => !entry.isDirectory() || hasAnyFile(join(effortsDir, entry.name)))
    .map(entry => entry.name)
    .sort()
}

export function listCommittedEfforts(root = defaultRoot) {
  const effortsDir = join(root, harness, 'efforts')
  if (!existsSync(effortsDir)) return []
  return readdirSync(effortsDir, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && existsSync(join(effortsDir, entry.name, 'golden.json')))
    .map(entry => entry.name)
    .sort()
}

export function runGate(options = {}) {
  const root = options.root ? resolve(options.root) : defaultRoot
  const argv = options.argv ?? process.argv.slice(2)
  const env = options.env ?? process.env
  const log = options.log ?? (message => console.info(message))
  const [command = 'check', requested] = argv
  const dev = env.PARITY_DEV_COMMIT || 'origin/dev'

  function git(...args) {
    return execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 }).trim()
  }

  function filesChanged(base) {
    return [...new Set([
      ...git('diff', '--name-only', '--no-renames', '-z', base).split('\0'),
      ...git('ls-files', '--others', '--exclude-standard', '-z').split('\0'),
    ])].filter(Boolean)
  }

  const testTree = options.testTree ?? ((cwd, task, nuxtBuildDir) => {
    const cli = join(cwd, 'node_modules/vitest/vitest.mjs')
    run(process.execPath, [cli, 'run', '--config', `${harness}/vitest.config.ts`], cwd, {
      PARITY_TASK: JSON.stringify(task),
      PARITY_MODE: task.mode,
      ...(nuxtBuildDir ? { PARITY_NUXT_BUILD: nuxtBuildDir } : {}),
      VITE_CONFIG_NATIVE_IGNORE_WARNING: 'true',
      TZ: 'UTC',
    })
  })

  const archive = options.archive ?? ((base, cwd) => {
    mkdirSync(cwd)
    run('bash', ['-o', 'pipefail', '-c', 'git archive "$1" | tar -xf - -C "$2"', 'archive', base, cwd], root)
    // Only the test harness and its scenarios cross the Git snapshot boundary.
    const dest = join(cwd, harness)
    rmSync(dest, { recursive: true, force: true })
    cpSync(join(root, harness), dest, { recursive: true })
    const dependencyFiles = filesChanged(base).filter(file =>
      /(^|\/)(package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|\.npmrc)$|^patches\//u.test(file))
    if (dependencyFiles.length) {
      run('pnpm', ['install', '--frozen-lockfile', '--ignore-scripts'], cwd, env)
    } else if (existsSync(join(root, 'node_modules'))) {
      symlinkSync(realpathSync(join(root, 'node_modules')), join(cwd, 'node_modules'), 'dir')
    }
  })

  function artifact(effort) {
    if (!/^[a-z0-9][a-z0-9-]*$/u.test(effort)) throw new Error(`Invalid parity effort name ${effort}`)
    return join(root, harness, 'efforts', effort, 'golden.json')
  }

  function recordedBase(path) {
    const base = JSON.parse(readFileSync(path, 'utf8')).base
    if (typeof base !== 'string' || !/^[a-f0-9]{40}$/u.test(base)) throw new Error('Expected a full base commit in golden.json')
    return base
  }

  if (command === 'sentinels') {
    testTree(root, { mode: 'sentinels' })
    return
  }
  if (!['capture', 'check'].includes(command) || (command === 'capture' && !requested)) {
    throw new Error('Usage: node tests/capability-off-parity/gate.mjs capture <effort> | check [effort] | sentinels')
  }
  const latest = git('rev-parse', '--verify', `${dev}^{commit}`)
  const base = git('merge-base', '--all', latest, 'HEAD')
  if (!/^[a-f0-9]{40}$/u.test(base)) throw new Error('Expected one merge base with dev')
  const changed = filesChanged(base)
  const selection = selectEffortsForCheck({
    changedFiles: changed,
    committedEfforts: listCommittedEfforts(root),
    existingEfforts: listExistingEfforts(root),
    requested,
  })
  if (command === 'check') {
    for (const effort of selection.retired) {
      log(`Skipping retired parity effort: ${effort} (folder deleted)`)
    }
  }
  if (env.PARITY_REQUIRE_EFFORT === 'true' && !selection.active.length) {
    throw new Error('The dark merge has no parity effort folder')
  }
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'budds-capability-off-')))
  try {
    const selectedEfforts = command === 'capture'
      ? [{ effort: requested, replayHead: true }]
      : selection.efforts
    const archivePaths = new Map()
    for (const { effort, replayHead } of selectedEfforts) {
      const golden = artifact(effort)
      const pin = replayHead || command === 'capture' ? base : recordedBase(golden)
      if (command === 'check' && (recordedBase(golden) !== pin || git('merge-base', pin, latest) !== pin)) {
        throw new Error(`Recorded base for ${effort} must be the merge base with dev`)
      }
      let checkout = archivePaths.get(pin)
      if (!checkout) {
        checkout = join(scratch, pin)
        archive(pin, checkout)
        archivePaths.set(pin, checkout)
      }
      const fresh = join(scratch, effort + '.json')
      testTree(checkout, { mode: 'capture', effort, base: pin, output: fresh })
      const captured = goldenFromCapture(JSON.parse(readFileSync(fresh, 'utf8')))
      if (command === 'capture') {
        writeFileSync(golden, canonicalJson(captured))
      } else {
        assertCapturedArtifact(JSON.parse(readFileSync(golden, 'utf8')), captured, pin)
        testTree(replayHead ? root : checkout, { mode: 'check', effort, base: pin, input: fresh, head: replayHead,
          changed: replayHead ? changed : [] }, replayHead ? join(scratch, `nuxt-head-${effort}`) : undefined)
      }
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}

const invokedPath = process.argv[1]
if (invokedPath && existsSync(invokedPath) && realpathSync(resolve(invokedPath)) === realpathSync(fileURLToPath(import.meta.url))) {
  try {
    runGate()
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
