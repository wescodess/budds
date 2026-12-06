import { spawnSync } from 'node:child_process'
import { cp, mkdir, mkdtemp, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ORDINARY_PARITY_DEV, ORDINARY_PARITY_RECORD_MODE, ORDINARY_PARITY_TEST } from '../tests/support/ordinary-parity-contract.ts'

const root = fileURLToPath(new URL('..', import.meta.url))
const [option, destination, ...extra] = process.argv.slice(2)
if (extra.length || option && (option !== '--record' || !destination))
  throw new Error('Use --record with an output file to capture pinned observations')
const suites = [
  'server/api/pilot-ordinary-registrations.test.ts',
  'server/api/disclosure-off-parity.test.ts',
  'server/api/ordinary-mounted-parity.test.ts',
  'convex/courses.test.ts',
  'convex/learnV2PilotWorkerParity.test.ts',
  'convex/learnV2MeasurementDueWork.test.ts',
  'convex/learnV2Plans.test.ts',
  'convex/learnV2SessionContent.test.ts',
]
const support = [
  'vitest.config.ts',
  'tests/support/ordinary-parity-case.ts',
  'tests/support/ordinary-parity-contract.ts',
  'tests/support/ordinary-parity-effects.ts',
  'tests/support/ordinary-parity-reachability.ts',
  'tests/support/ordinary-parity-inventory.ts',
  'tests/support/ordinary-parity-setup.ts',
  'tests/fixtures/learn-v2-ordinary-canvas.ts',
  'tests/fixtures/learn-v2-pilot-work.ts',
  'tests/fixtures/learn-v2-pilot-cost',
]

function runStep(command, args, options, name) {
  const result = spawnSync(command, args, options)
  if (result.error) throw result.error
  if (result.status !== 0) {
    throw new Error(result.signal ? `${name} terminated by signal ${result.signal}` : `${name} exited with status ${result.status}`)
  }
}

const work = await mkdtemp(join(tmpdir(), 'budds-pinned-parity-'))
const archivePath = join(work, 'archive.tar')
const tree = join(work, 'tree')
try {
  await mkdir(tree)
  runStep('git', ['archive', '--format=tar', '--output', archivePath, ORDINARY_PARITY_DEV], {
    cwd: root, stdio: ['ignore', 'inherit', 'inherit'],
  }, 'git archive')
  runStep('tar', ['-xf', archivePath, '-C', tree], { stdio: ['ignore', 'inherit', 'inherit'] }, 'tar')
  await rm(archivePath, { force: true })
  for (const path of [...suites, ...support]) {
    const target = resolve(tree, path)
    await mkdir(dirname(target), { recursive: true })
    await cp(resolve(root, path), target, { recursive: true })
  }
  await symlink(resolve(root, 'node_modules'), resolve(tree, 'node_modules'), 'dir')
  await symlink(resolve(root, '.nuxt'), resolve(tree, '.nuxt'), 'dir')

  const pattern = ORDINARY_PARITY_TEST.replaceAll('[', '\\[').replaceAll(']', '\\]')
  const env = { ...process.env, [ORDINARY_PARITY_RECORD_MODE]: ORDINARY_PARITY_DEV }
  delete env.LEARN_V2_ORDINARY_PARITY_OBSERVATIONS
  if (destination) env.LEARN_V2_ORDINARY_PARITY_OBSERVATIONS = resolve(destination)
  const run = spawnSync(process.execPath, [resolve(tree, 'node_modules/vitest/vitest.mjs'), 'run',
    '--reporter=dot', '--maxWorkers=1', '--testTimeout=30000', '--silent=true', '-t', pattern, ...suites], {
    cwd: tree, stdio: 'inherit', env,
  })
  if (run.error) throw run.error
  if (run.status !== 0) throw new Error(`Parity replay failed at pinned dev ${ORDINARY_PARITY_DEV}`)
  console.log(`${destination ? 'Recorded ordinary parity observations' : 'Verified ordinary parity goldens'} on dev ${ORDINARY_PARITY_DEV}`)
} finally {
  await rm(work, { force: true, recursive: true })
}
