import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const defaultRoot = resolve(import.meta.dirname, '..')

export const TODAY_POINTERS_TEST_FILE = 'convex/learnV2TodayPointers.test.ts'
export const POST_SEAL_TEST_FILE = 'convex/learnV2PostSealTransitions.test.ts'

export const UNIT_TEST_SHARD_COUNT = 3
export const UNIT_TEST_PARITY_GOLDENS_SHARD = UNIT_TEST_SHARD_COUNT
export const UNIT_TEST_LONG_CONTRACT_EXCLUDES = Object.freeze([
  TODAY_POINTERS_TEST_FILE,
  POST_SEAL_TEST_FILE,
])

const DEFAULT_IGNORED_DIRS = new Set([
  '.git',
  '.nuxt',
  '.output',
  '.nitro',
  '.cache',
  'dist',
  'node_modules',
  'coverage',
])

// Measured unit test durations (seconds) from GitHub Actions `Test Pipeline`
// runs on `dev` (ubuntu-latest 2-vCPU runners, refreshed with recent parity
// and Learn V2 shard timings). Unmeasured or newly added test files fall back
// deterministically to file-size weighting.
export const UNIT_TEST_FILE_WEIGHTS = Object.freeze({
  'convex/learnV2Measurement.e2e.test.ts': 371,
  'convex/learnV2Separation.test.ts': 365,
  'scripts/learn-v2-scorer-harness.test.ts': 363,
  'server/api/export/me.get.test.ts': 117,
  'server/api/pilot-space-inventory.test.ts': 108,
  'server/api/pilot-cost-parity.test.ts': 106,
  'convex/learnV2Sources.test.ts': 103,
  'server/api/pilot-ordinary-registrations.test.ts': 92,
  'convex/learnV2R5IssuanceAndV2Rubric.test.ts': 85,
  'convex/learnV2TodayDelivery.test.ts': 70,
  'shared/e2e-stack-runtime.test.ts': 63,
  'convex/learnV2MeasurementReports.test.ts': 61,
  'convex/learnV2C5ReportsIntegration.test.ts': 52,
  'convex/learnV2ArtifactPreparation.test.ts': 43,
  'convex/learnV2ArtifactLineage.test.ts': 41,
  'convex/learnV2CanvasContract.test.ts': 39,
  'convex/learnV2PostSealRuntime.test.ts': 22,
  'convex/learnPhaseGDownstreamRights.test.ts': 20,
  'server/api/stored-work-off-parity-inventory.test.ts': 18,
  'convex/quizGrading.job.test.ts': 17,
  'server/api/disclosure-off-parity.test.ts': 16,
  'scripts/learn-v2-measurement-report.test.ts': 16,
  'shared/learn-adaptive-outcome-metrics.test.ts': 13,
  'shared/ci-test-partitions.test.ts': 13,
  'convex/learnV2MeasurementDueWork.test.ts': 13,
  'convex/learnV2AssessmentLineage.test.ts': 13,
  'convex/learnV2PrivacyReadBudget.test.ts': 11,
  'scripts/design-capture.test.ts': 9,
  'convex/learnV2SessionContentPhaseD.test.ts': 8,
  'convex/learnV2SchedulingProjection.test.ts': 7,
  'convex/learnV2C5OffParity.test.ts': 7,
  'convex/learnV2TeachingReads.test.ts': 6,
  'convex/learnV2PostSealTeaching.test.ts': 6,
  'convex/folders.test.ts': 6,
  'convex/learnPhaseGDiscoveryAction.test.ts': 6,
  'convex/learnV2DisclosureOffParity.test.ts': 5,
  'convex/learnV2CalibrationWorkload.test.ts': 5,
  'convex/learnV2PhaseDServerExits.test.ts': 5,
  'convex/learnM2AccessOwnerMarkerGuard.test.ts': 5,
  'convex/learnV2FirstIndependentClaim.test.ts': 4,
  'convex/audioOverviewInterjectionsV2.test.ts': 4,
  'convex/learnAdaptiveCanvas.test.ts': 4,
  'convex/learnV2Mastery.test.ts': 4,
  'convex/learnM2BoundedScanGuard.test.ts': 4,
  'shared/learn-adaptive-operational-metrics.test.ts': 4,
  'shared/e2e-synthetic-approval-cli.test.ts': 3,
  'convex/learnV2ExportExposure.test.ts': 3,
})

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
 * Deterministic locale-independent string comparison.
 * @param {string} left
 * @param {string} right
 */
function comparePaths(left, right) {
  if (left < right) return -1
  if (left > right) return 1
  return 0
}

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

/**
 * Converts a POSIX glob pattern supporting `**` and `*` into a full-path RegExp.
 * @param {string} pattern
 */
function posixGlobToRegExp(pattern) {
  const normalized = pattern.replaceAll('\\', '/').replace(/^\.\//u, '')
  let regexSource = '^'
  for (let i = 0; i < normalized.length; i++) {
    const ch = normalized[i]
    if (ch === '*') {
      if (normalized[i + 1] === '*') {
        if (normalized[i + 2] === '/') {
          regexSource += '(?:.*/)?'
          i += 2
        } else {
          regexSource += '.*'
          i += 1
        }
      } else {
        regexSource += '[^/]*'
      }
    } else if (ch === '?') {
      regexSource += '[^/]'
    } else {
      regexSource += ch.replace(/[.+^${}()|[\]\\]/gu, '\\$&')
    }
  }
  regexSource += '$'
  return new RegExp(regexSource, 'u')
}

/**
 * Strips JS/TS comments without touching string literals (which may contain
 * glob sequences such as `convex/**\/*.test.ts`).
 * @param {string} source
 */
function stripCommentsPreservingStrings(source) {
  let out = ''
  let quote = null
  for (let i = 0; i < source.length; i++) {
    const ch = source[i]
    const next = source[i + 1]
    if (quote) {
      out += ch
      if (ch === '\\' && i + 1 < source.length) {
        out += next
        i += 1
      } else if (ch === quote) {
        quote = null
      }
      continue
    }
    if (ch === '\'' || ch === '"' || ch === '`') {
      quote = ch
      out += ch
      continue
    }
    if (ch === '/' && next === '/') {
      while (i < source.length && source[i] !== '\n') i += 1
      if (i < source.length) out += '\n'
      continue
    }
    if (ch === '/' && next === '*') {
      i += 2
      while (i < source.length && !(source[i] === '*' && source[i + 1] === '/')) i += 1
      i += 1
      continue
    }
    out += ch
  }
  return out
}

/**
 * Extracts a string-array property (e.g. `include: [...]` or `exclude: [...]`)
 * from `vitest.config.ts`.
 * @param {string} configSource
 * @param {'include' | 'exclude'} propertyName
 * @returns {string[] | null}
 */
function extractVitestStringArray(configSource, propertyName) {
  const stripped = stripCommentsPreservingStrings(configSource)
  const match = new RegExp(`\\b${propertyName}\\s*:\\s*\\[([\\s\\S]*?)\\]`, 'u').exec(stripped)
  if (!match) return null
  /** @type {string[]} */
  const values = []
  const literalRegex = /(['"])((?:\\.|(?!\1)[^\\\r\n])*)\1/gu
  for (const item of match[1].matchAll(literalRegex)) {
    values.push(item[2])
  }
  return values
}

/**
 * Recursively collects POSIX relative file paths under `baseDir`.
 * @param {string} root
 * @param {string} relDir
 * @param {string[]} out
 */
function walkFiles(root, relDir, out) {
  const absDir = relDir ? join(root, relDir) : root
  if (!existsSync(absDir)) return
  const entries = readdirSync(absDir, { withFileTypes: true })
  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (DEFAULT_IGNORED_DIRS.has(entry.name)) continue
      const nextRel = relDir ? `${relDir}/${entry.name}` : entry.name
      walkFiles(root, nextRel, out)
    } else if (entry.isFile()) {
      out.push(relDir ? `${relDir}/${entry.name}` : entry.name)
    }
  }
}

/**
 * Reads `vitest.config.ts` include/exclude rules from `root`.
 * @param {string} [root]
 */
export function readVitestUnitConfigRules(root = defaultRoot) {
  const configPath = join(root, 'vitest.config.ts')
  if (!existsSync(configPath)) {
    throw new Error(`Missing vitest.config.ts at ${configPath}`)
  }
  const source = readFileSync(configPath, 'utf8')
  const include = extractVitestStringArray(source, 'include')
  if (!include || include.length === 0) {
    throw new Error(`Could not parse non-empty test.include array from ${configPath}`)
  }
  const exclude = extractVitestStringArray(source, 'exclude') ?? []
  return { include, exclude }
}

/**
 * Dynamically discovers all unit test files matching `vitest.config.ts`
 * include/exclude rules.
 * @param {string} [root]
 */
export function discoverUnitTestFiles(root = defaultRoot) {
  const { include, exclude } = readVitestUnitConfigRules(root)
  const excludeRegexes = exclude.map(posixGlobToRegExp)
  const matched = new Set()

  for (const pattern of include) {
    const normalized = pattern.replaceAll('\\', '/').replace(/^\.\//u, '')
    if (!/[*?]/u.test(normalized)) {
      const absFile = join(root, normalized)
      if (!existsSync(absFile)) {
        throw new Error(`vitest.config.ts include entry does not exist on disk: ${normalized}`)
      }
      if (!excludeRegexes.some(regex => regex.test(normalized))) {
        matched.add(normalized)
      }
      continue
    }

    const firstWildcard = normalized.search(/[*?]/u)
    const slashBeforeWildcard = normalized.lastIndexOf('/', firstWildcard)
    const prefixDir = slashBeforeWildcard === -1 ? '' : normalized.slice(0, slashBeforeWildcard)
    const regex = posixGlobToRegExp(normalized)
    /** @type {string[]} */
    const candidates = []
    walkFiles(root, prefixDir, candidates)
    let matchedPattern = false
    for (const file of candidates) {
      if (regex.test(file) && !excludeRegexes.some(ex => ex.test(file))) {
        matchedPattern = true
        matched.add(file)
      }
    }
    if (!matchedPattern) {
      throw new Error(`vitest.config.ts include pattern matched zero files: ${pattern}`)
    }
  }

  return [...matched].sort(comparePaths)
}

/**
 * Estimates a deterministic positive weight (in seconds) for a unit test file.
 * Uses empirical CI telemetry when available, falling back to file byte size
 * for newly added or unmeasured files.
 * @param {string} file
 * @param {string} [root]
 * @param {Record<string, number>} [measuredWeights]
 */
export function estimateUnitTestWeight(file, root = defaultRoot, measuredWeights = UNIT_TEST_FILE_WEIGHTS) {
  if (Object.hasOwn(measuredWeights, file)) {
    const measured = measuredWeights[file]
    if (typeof measured === 'number' && Number.isFinite(measured) && measured > 0) {
      return measured
    }
  }
  const absPath = join(root, file)
  if (!existsSync(absPath)) {
    return 1
  }
  const bytes = statSync(absPath).size
  return Math.max(1, Math.min(30, Math.ceil(bytes / 32768)))
}

/**
 * Deterministic Longest-Processing-Time-First (LPT) bin packer across `shardCount`
 * shards with deterministic path tie-breaking.
 * @param {readonly { file: string, weight: number }[]} weightedFiles
 * @param {number} [shardCount]
 */
export function packUnitTestShards(weightedFiles, shardCount = UNIT_TEST_SHARD_COUNT) {
  if (!Number.isInteger(shardCount) || shardCount < 1) {
    throw new Error(`Invalid shard count "${String(shardCount)}". Expected a positive integer.`)
  }
  if (weightedFiles.length < shardCount) {
    throw new Error(`Cannot pack ${weightedFiles.length} unit test file(s) into ${shardCount} non-empty shards`)
  }

  const normalized = weightedFiles.map((entry) => {
    if (typeof entry.file !== 'string' || entry.file.length === 0) {
      throw new Error('Weighted unit test entry must have a non-empty file path')
    }
    if (typeof entry.weight !== 'number' || !Number.isFinite(entry.weight) || entry.weight <= 0) {
      throw new Error(`Invalid weight for "${entry.file}": ${String(entry.weight)}`)
    }
    return { file: entry.file, weight: entry.weight }
  })

  // LPT order: heaviest first, tie-break deterministically by sorted path.
  const ordered = [...normalized].sort((left, right) => {
    if (right.weight !== left.weight) return right.weight - left.weight
    return comparePaths(left.file, right.file)
  })

  /** @type {Array<{ shard: number, files: string[], totalWeight: number }>} */
  const bins = Array.from({ length: shardCount }, (_, index) => ({
    shard: index + 1,
    files: [],
    totalWeight: 0,
  }))

  for (const item of ordered) {
    let bestBin = bins[0]
    for (let i = 1; i < bins.length; i++) {
      const candidate = bins[i]
      if (
        candidate.totalWeight < bestBin.totalWeight
        || (candidate.totalWeight === bestBin.totalWeight && candidate.files.length < bestBin.files.length)
        || (
          candidate.totalWeight === bestBin.totalWeight
          && candidate.files.length === bestBin.files.length
          && candidate.shard < bestBin.shard
        )
      ) {
        bestBin = candidate
      }
    }
    bestBin.files.push(item.file)
    bestBin.totalWeight += item.weight
  }

  /** @type {Record<number, { shard: number, files: string[], totalWeight: number }>} */
  const shards = {}
  for (const bin of bins) {
    bin.files.sort(comparePaths)
    shards[bin.shard] = bin
  }

  return shards
}

/**
 * Resolves a deterministic, exhaustive 1-to-1 weighted partition of all
 * Vitest unit test files across `shardCount` shards.
 * @param {string} [root]
 * @param {{ shardCount?: number, measuredWeights?: Record<string, number>, excludeFiles?: readonly string[] }} [options]
 */
export function resolveUnitTestShards(root = defaultRoot, options = {}) {
  const shardCount = options.shardCount ?? UNIT_TEST_SHARD_COUNT
  const measuredWeights = options.measuredWeights ?? UNIT_TEST_FILE_WEIGHTS
  const excludedFiles = [...new Set(options.excludeFiles ?? resolveUnitTestExcludes(root))].sort(comparePaths)
  const excludeSet = new Set(excludedFiles)

  const allConfigFiles = discoverUnitTestFiles(root)
  const expectedFiles = allConfigFiles.filter(file => !excludeSet.has(file))

  const weightedFiles = expectedFiles.map(file => ({
    file,
    weight: estimateUnitTestWeight(file, root, measuredWeights),
  }))

  const shards = packUnitTestShards(weightedFiles, shardCount)

  // Verify exact 1-to-1 partition completeness before returning.
  const seen = new Map()
  let totalWeight = 0
  for (let shard = 1; shard <= shardCount; shard++) {
    const entry = shards[shard]
    if (!entry || !Array.isArray(entry.files) || entry.files.length === 0) {
      throw new Error(`Unit test shard ${shard}/${shardCount} resolved to zero files`)
    }
    totalWeight += entry.totalWeight
    for (const file of entry.files) {
      const prev = seen.get(file)
      if (prev !== undefined) {
        throw new Error(`Unit test file "${file}" assigned to multiple shards: ${prev}, ${shard}`)
      }
      if (excludeSet.has(file)) {
        throw new Error(`Excluded unit file "${file}" leaked into unit shard ${shard}`)
      }
      seen.set(file, shard)
    }
  }

  const dropped = expectedFiles.filter(file => !seen.has(file))
  if (dropped.length > 0) {
    throw new Error(`Unit test shard partition dropped files: ${dropped.join(', ')}`)
  }

  return {
    shardCount,
    allConfigFiles,
    expectedFiles,
    excludedFiles,
    totalWeight,
    shards,
  }
}

/**
 * Parses and validates a 1-based shard index in `1..shardCount`.
 * @param {string | number} rawShardIndex
 * @param {number} [shardCount]
 */
export function parseUnitShardIndex(rawShardIndex, shardCount = UNIT_TEST_SHARD_COUNT) {
  if (typeof rawShardIndex === 'number') {
    if (Number.isInteger(rawShardIndex) && rawShardIndex >= 1 && rawShardIndex <= shardCount) {
      return rawShardIndex
    }
  } else if (typeof rawShardIndex === 'string' && /^[1-9]\d*$/u.test(rawShardIndex)) {
    const parsed = Number.parseInt(rawShardIndex, 10)
    if (parsed >= 1 && parsed <= shardCount) {
      return parsed
    }
  }
  throw new Error(`Invalid unit shard "${String(rawShardIndex)}". Expected an integer between 1 and ${shardCount}.`)
}

/**
 * Runs a single weighted unit test shard via Vitest.
 * @param {string | number} rawShardIndex
 * @param {string} [root]
 */
export function runUnitTestShard(rawShardIndex, root = defaultRoot) {
  const shardIndex = parseUnitShardIndex(rawShardIndex, UNIT_TEST_SHARD_COUNT)
  const { shardCount, shards } = resolveUnitTestShards(root)
  const shard = shards[shardIndex]
  console.info(
    `[ci-test-partitions] Running weighted unit shard ${shardIndex}/${shardCount} `
    + `(${shard.files.length} files, est. weight ${shard.totalWeight}s)`,
  )
  const vitestCli = join(root, 'node_modules/vitest/vitest.mjs')
  // Pass `--shard=1/1` so Vitest runs 100% of this shard's explicit file list
  // while flagging the run as sharded for `tests/support/ordinary-parity-setup.ts:25`
  // (cross-shard parity completeness is enforced by `shared/ci-test-partitions.test.ts`).
  const result = spawnSync(
    process.execPath,
    [vitestCli, 'run', '--shard=1/1', '--testTimeout=30000', ...shard.files],
    {
      cwd: root,
      stdio: 'inherit',
    },
  )
  if (result.error) throw result.error
  if (result.status !== 0) {
    throw new Error(`Unit test shard ${shardIndex}/${shardCount} exited with ${result.status ?? result.signal}`)
  }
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

  return [...matched].sort(comparePaths)
}

/**
 * Dynamically resolves all unit test files excluded from `test-unit` because
 * they already run in mandatory co-scheduled CI jobs with identical `classify`
 * gating (`learn-v2-beta-unit`, `learn-v2-post-seal-calendar`, and
 * `learn-v2-today-pointers-shards`).
 * @param {string} [root]
 */
export function resolveUnitTestExcludes(root = defaultRoot) {
  const betaScope = resolveLearnV2BetaUnitScope(root)
  return [...new Set([...UNIT_TEST_LONG_CONTRACT_EXCLUDES, ...betaScope])].sort(comparePaths)
}

export const UNIT_TEST_EXCLUDES = Object.freeze(resolveUnitTestExcludes(defaultRoot))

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
    const resolvedFiles = [...files].sort(comparePaths)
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
  if (command === 'run-unit-shard') {
    if (!target) throw new Error(`Usage: node scripts/ci-test-partitions.mjs run-unit-shard <1..${UNIT_TEST_SHARD_COUNT}>`)
    runUnitTestShard(target)
    return
  }
  if (command === 'list-unit-shards') {
    const resolved = resolveUnitTestShards()
    if (target) {
      const shardIndex = parseUnitShardIndex(target, resolved.shardCount)
      process.stdout.write(`${resolved.shards[shardIndex].files.join('\n')}\n`)
      return
    }
    const summary = {
      shardCount: resolved.shardCount,
      totalFiles: resolved.expectedFiles.length,
      excludedFileCount: resolved.excludedFiles.length,
      excludedFiles: resolved.excludedFiles,
      totalWeight: resolved.totalWeight,
      shards: Object.values(resolved.shards).map(shard => ({
        shard: shard.shard,
        fileCount: shard.files.length,
        totalWeight: shard.totalWeight,
        topFiles: shard.files
          .map(file => ({ file, weight: estimateUnitTestWeight(file) }))
          .sort((left, right) => right.weight - left.weight || comparePaths(left.file, right.file))
          .slice(0, 5),
      })),
    }
    process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`)
    return
  }
  throw new Error('Usage: node scripts/ci-test-partitions.mjs <today-pointers-pattern|run-beta-unit|list-beta-unit|run-unit-shard|list-unit-shards> [id]')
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
