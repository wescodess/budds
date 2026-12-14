import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const defaultRoot = resolve(import.meta.dirname, '..')

export const TODAY_POINTERS_TEST_FILE = 'convex/learnV2TodayPointers.test.ts'
export const POST_SEAL_TEST_FILE = 'convex/learnV2PostSealTransitions.test.ts'

// Current measured GitHub runner timings before balancing were:
// - Slice 1 (`^all expiry routes preserve `): ~431s (255 cases)
// - Slice 2 (`^Today startable implies start and `): ~23s (136 cases)
// - Slice 3 (complement): ~911s (422 cases)
//
// Merging slices 1 + 2 (~454s) and partitioning slice 3 by initial character
// `[A-Za-d]` vs `(?![A-Za-d])` (~457s / ~454s) balances all 3 parallel runners
// while guaranteeing a tautological, mutually exclusive, exhaustive partition
// over all current and future test names and keeping every `describe` block's
// shared `beforeAll` fixture intact on a single runner (`--maxWorkers=1`).
const TODAY_POINTERS_HEAD_PREFIX = 'all expiry routes preserve |Today startable implies start and '

export const TODAY_POINTERS_SLICES = Object.freeze([
  Object.freeze({
    id: 'expiry-and-startable',
    label: '1/3',
    pattern: `^(${TODAY_POINTERS_HEAD_PREFIX})`,
  }),
  Object.freeze({
    id: 'pointers-a',
    label: '2/3',
    pattern: `^(?!${TODAY_POINTERS_HEAD_PREFIX})[A-Za-d]`,
  }),
  Object.freeze({
    id: 'pointers-b',
    label: '3/3',
    pattern: `^(?!${TODAY_POINTERS_HEAD_PREFIX})(?![A-Za-d])`,
  }),
])

export const LEARN_V2_BETA_UNIT_EXCLUDES = Object.freeze([
  TODAY_POINTERS_TEST_FILE,
  POST_SEAL_TEST_FILE,
])

// Dedicated heavy beta unit files (~382s and ~374s) run on separate parallel
// runners so they never serialize behind each other or behind the remaining
// 100+ unit contract files (`core`).
export const LEARN_V2_BETA_UNIT_DEDICATED = Object.freeze({
  separation: Object.freeze(['convex/learnV2Separation.test.ts']),
  measurement: Object.freeze(['convex/learnV2Measurement.e2e.test.ts']),
})

export const LEARN_V2_BETA_UNIT_PARTITIONS = Object.freeze(/** @type {const} */ ([
  'separation',
  'measurement',
  'core',
]))

/**
 * @param {string} sliceId
 */
export function getTodayPointersSlice(sliceId) {
  const slice = TODAY_POINTERS_SLICES.find(entry => entry.id === sliceId)
  if (!slice) {
    const allowed = TODAY_POINTERS_SLICES.map(entry => entry.id).join(', ')
    throw new Error(`Unknown Today Pointers slice "${sliceId}". Expected one of: ${allowed}`)
  }
  return slice
}

/**
 * @param {readonly string[]} testNames
 */
export function matchTodayPointersSlices(testNames) {
  const compiled = TODAY_POINTERS_SLICES.map(slice => ({
    ...slice,
    regex: new RegExp(slice.pattern),
  }))
  /** @type {Record<string, string[]>} */
  const bySlice = Object.fromEntries(compiled.map(slice => [slice.id, []]))
  /** @type {string[]} */
  const dropped = []
  /** @type {Array<{ name: string, slices: string[] }>} */
  const duplicated = []

  for (const name of testNames) {
    const matched = compiled.filter(slice => slice.regex.test(name))
    if (matched.length === 0) {
      dropped.push(name)
    } else if (matched.length > 1) {
      duplicated.push({ name, slices: matched.map(slice => slice.id) })
    } else {
      bySlice[matched[0].id].push(name)
    }
  }

  return { bySlice, dropped, duplicated }
}

function globTokenToMatcher(token) {
  const normalized = token.replaceAll('\\', '/')
  const slashIndex = normalized.lastIndexOf('/')
  const dir = slashIndex === -1 ? '.' : normalized.slice(0, slashIndex)
  const filePattern = slashIndex === -1 ? normalized : normalized.slice(slashIndex + 1)
  const escaped = filePattern
    .replace(/[.+^${}()|[\]\\]/gu, '\\$&')
    .replaceAll('*', '[^/]*')
  return {
    dir,
    regex: new RegExp(`^${escaped}$`),
  }
}

export function resolveLearnV2BetaUnitScope(root = defaultRoot) {
  const pkgPath = join(root, 'package.json')
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'))
  const script = pkg?.scripts?.['test:learn-v2:unit']
  if (typeof script !== 'string' || !script.startsWith('vitest run ')) {
    throw new Error(`Unexpected package.json scripts["test:learn-v2:unit"]: ${String(script)}`)
  }
  const tokens = script.slice('vitest run '.length).trim().split(/\s+/u).filter(Boolean)
  const matched = new Set()

  for (const token of tokens) {
    if (token.startsWith('-')) continue
    const { dir, regex } = globTokenToMatcher(token)
    const absDir = resolve(root, dir)
    if (!existsSync(absDir)) {
      throw new Error(`Learn V2 beta unit directory does not exist: ${dir}`)
    }
    const entries = readdirSync(absDir, { withFileTypes: true })
    let foundAny = false
    for (const entry of entries) {
      if (!entry.isFile()) continue
      if (regex.test(entry.name)) {
        foundAny = true
        matched.add(dir === '.' ? entry.name : `${dir}/${entry.name}`)
      }
    }
    if (!foundAny) {
      throw new Error(`Learn V2 beta unit pattern matched zero files: ${token}`)
    }
  }

  return [...matched].sort()
}

export function resolveLearnV2BetaUnitPartitions(root = defaultRoot) {
  const allScopeFiles = resolveLearnV2BetaUnitScope(root)
  const excludeSet = new Set(LEARN_V2_BETA_UNIT_EXCLUDES)
  const expectedFiles = allScopeFiles.filter(file => !excludeSet.has(file))
  const expectedSet = new Set(expectedFiles)

  const dedicatedAssigned = new Set()
  /** @type {{ separation: string[], measurement: string[], core: string[] }} */
  const partitions = {
    separation: [],
    measurement: [],
    core: [],
  }

  for (const [name, files] of Object.entries(LEARN_V2_BETA_UNIT_DEDICATED)) {
    const resolvedFiles = [...files].sort()
    for (const file of resolvedFiles) {
      if (!expectedSet.has(file)) {
        throw new Error(`Dedicated beta partition "${name}" references file outside Learn V2 beta unit scope: ${file}`)
      }
      if (dedicatedAssigned.has(file)) {
        throw new Error(`Dedicated beta partition "${name}" duplicates file: ${file}`)
      }
      dedicatedAssigned.add(file)
    }
    partitions[/** @type {'separation' | 'measurement'} */ (name)] = resolvedFiles
  }

  partitions.core = expectedFiles.filter(file => !dedicatedAssigned.has(file))

  // Verify exact 1-to-1 partition completeness before returning.
  const seen = new Map()
  for (const partitionName of LEARN_V2_BETA_UNIT_PARTITIONS) {
    const files = partitions[partitionName]
    if (!Array.isArray(files) || files.length === 0) {
      throw new Error(`Learn V2 beta unit partition "${partitionName}" resolved to zero files`)
    }
    for (const file of files) {
      const prev = seen.get(file)
      if (prev) {
        throw new Error(`Learn V2 beta unit file "${file}" assigned to multiple partitions: ${prev}, ${partitionName}`)
      }
      seen.set(file, partitionName)
    }
  }

  const dropped = expectedFiles.filter(file => !seen.has(file))
  if (dropped.length > 0) {
    throw new Error(`Learn V2 beta unit partition dropped files: ${dropped.join(', ')}`)
  }

  return {
    allScopeFiles,
    expectedFiles,
    excludedFiles: [...LEARN_V2_BETA_UNIT_EXCLUDES],
    partitions,
  }
}

export function runLearnV2BetaUnitPartition(partitionId, root = defaultRoot) {
  if (!LEARN_V2_BETA_UNIT_PARTITIONS.includes(partitionId)) {
    throw new Error(`Unknown Learn V2 beta unit partition "${partitionId}". Expected one of: ${LEARN_V2_BETA_UNIT_PARTITIONS.join(', ')}`)
  }
  const { partitions } = resolveLearnV2BetaUnitPartitions(root)
  const files = partitions[partitionId]
  console.info(`[ci-test-partitions] Running Learn V2 beta unit partition "${partitionId}" (${files.length} file${files.length === 1 ? '' : 's'})`)
  const vitestCli = join(root, 'node_modules/vitest/vitest.mjs')
  const result = spawnSync(process.execPath, [vitestCli, 'run', ...files], {
    cwd: root,
    stdio: 'inherit',
  })
  if (result.error) throw result.error
  if (result.status !== 0) {
    throw new Error(`Learn V2 beta unit partition "${partitionId}" exited with ${result.status ?? result.signal}`)
  }
}

function main(argv = process.argv.slice(2)) {
  const [command, target] = argv
  if (command === 'today-pointers-pattern') {
    if (!target) throw new Error('Usage: node scripts/ci-test-partitions.mjs today-pointers-pattern <sliceId>')
    process.stdout.write(`${getTodayPointersSlice(target).pattern}\n`)
    return
  }
  if (command === 'run-beta-unit') {
    if (!target) throw new Error('Usage: node scripts/ci-test-partitions.mjs run-beta-unit <partitionId>')
    runLearnV2BetaUnitPartition(target)
    return
  }
  if (command === 'list-beta-unit') {
    const { partitions } = resolveLearnV2BetaUnitPartitions()
    if (target) {
      if (!Object.hasOwn(partitions, target)) {
        throw new Error(`Unknown Learn V2 beta unit partition "${target}"`)
      }
      process.stdout.write(`${partitions[target].join('\n')}\n`)
      return
    }
    process.stdout.write(`${JSON.stringify(partitions, null, 2)}\n`)
    return
  }
  throw new Error('Usage: node scripts/ci-test-partitions.mjs <today-pointers-pattern|run-beta-unit|list-beta-unit> [id]')
}

const invokedPath = process.argv[1]
if (invokedPath && existsSync(invokedPath) && realpathSync(resolve(invokedPath)) === realpathSync(fileURLToPath(import.meta.url))) {
  try {
    main()
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  }
}
