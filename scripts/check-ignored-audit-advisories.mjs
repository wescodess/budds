import { realpathSync } from 'node:fs'
import { readdir, readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const DEFAULT_METADATA_PATH = 'scripts/ignored-audit-advisories.json'
export const DEFAULT_API_BASE_URL = 'https://api.github.com'
export const DEFAULT_TIMEOUT_MS = 15_000

const GHSA_ID_PATTERN = /^GHSA-[a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4}$/i
const BUNDLE_CODE_EXTENSIONS = new Set(['.js', '.mjs', '.cjs'])

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function normalizePosixPath(value) {
  return value.replaceAll('\\', '/')
}

function formatTracking(metadata) {
  if (isNonEmptyString(metadata.trackingUrl)) {
    return `${metadata.tracking} (${metadata.trackingUrl})`
  }
  return metadata.tracking
}

export async function discoverManifestPaths(root) {
  const manifests = ['package.json']
  const workersDir = path.join(root, 'workers')
  let entries
  try {
    entries = await readdir(workersDir, { withFileTypes: true })
  }
  catch (error) {
    if (error && error.code === 'ENOENT') return manifests
    throw error
  }

  const workerNames = entries
    .filter(entry => entry.isDirectory())
    .map(entry => entry.name)
    .sort()

  for (const name of workerNames) {
    const relativePath = `workers/${name}/package.json`
    try {
      const info = await stat(path.join(root, relativePath))
      if (info.isFile()) manifests.push(relativePath)
    }
    catch (error) {
      if (!error || error.code !== 'ENOENT') throw error
    }
  }

  return manifests
}

export async function collectIgnoredAdvisories(root, manifestPaths) {
  const resolvedManifests = manifestPaths ?? await discoverManifestPaths(root)
  const ignoredByGhsa = new Map()
  const errors = []

  for (const manifestPath of resolvedManifests) {
    const normalizedManifest = normalizePosixPath(manifestPath)
    const fullPath = path.join(root, manifestPath)
    let manifest
    try {
      manifest = JSON.parse(await readFile(fullPath, 'utf8'))
    }
    catch (error) {
      errors.push(`Cannot read ${normalizedManifest}: ${error.message}`)
      continue
    }

    const ignoreGhsas = manifest?.pnpm?.auditConfig?.ignoreGhsas
    if (ignoreGhsas === undefined) continue
    if (!Array.isArray(ignoreGhsas)) {
      errors.push(`${normalizedManifest}: pnpm.auditConfig.ignoreGhsas must be an array of GHSA IDs.`)
      continue
    }

    const seenInManifest = new Set()
    for (const rawId of ignoreGhsas) {
      if (!isNonEmptyString(rawId) || !GHSA_ID_PATTERN.test(rawId)) {
        errors.push(`${normalizedManifest}: invalid GHSA ID "${String(rawId)}" in pnpm.auditConfig.ignoreGhsas.`)
        continue
      }
      const canonical = rawId.trim()
      const lower = canonical.toLowerCase()
      if (seenInManifest.has(lower)) {
        errors.push(`${normalizedManifest}: duplicate GHSA ID "${canonical}" in pnpm.auditConfig.ignoreGhsas.`)
        continue
      }
      seenInManifest.add(lower)

      const existingKey = [...ignoredByGhsa.keys()].find(key => key.toLowerCase() === lower)
      if (existingKey && existingKey !== canonical) {
        errors.push(`${normalizedManifest}: GHSA ID "${canonical}" casing conflicts with "${existingKey}".`)
        continue
      }
      const key = existingKey ?? canonical
      if (!ignoredByGhsa.has(key)) ignoredByGhsa.set(key, [])
      ignoredByGhsa.get(key).push(normalizedManifest)
    }
  }

  for (const manifests of ignoredByGhsa.values()) {
    manifests.sort()
  }

  return { ignoredByGhsa, errors, manifestPaths: resolvedManifests.map(normalizePosixPath) }
}

export async function loadAdvisoryMetadata(root, metadataPath = DEFAULT_METADATA_PATH) {
  const fullPath = path.join(root, metadataPath)
  let parsed
  try {
    parsed = JSON.parse(await readFile(fullPath, 'utf8'))
  }
  catch (error) {
    throw new Error(`Cannot read ${metadataPath}: ${error.message}`, { cause: error })
  }
  if (!isPlainObject(parsed)) {
    throw new Error(`${metadataPath} must contain a JSON object mapping GHSA IDs to metadata.`)
  }
  return parsed
}

export function validateIgnoredAdvisoryMetadata(ignoredByGhsa, metadata, metadataPath = DEFAULT_METADATA_PATH) {
  const errors = []
  const entries = []

  const metadataKeys = Object.keys(metadata).sort()
  for (const ghsaId of metadataKeys) {
    if (!GHSA_ID_PATTERN.test(ghsaId)) {
      errors.push(`${metadataPath}: invalid GHSA ID key "${ghsaId}".`)
      continue
    }
    const entry = metadata[ghsaId]
    if (!isPlainObject(entry)) {
      errors.push(`${metadataPath}: metadata for ${ghsaId} must be an object.`)
      continue
    }
    if (!isNonEmptyString(entry.package)) {
      errors.push(`${metadataPath}: ${ghsaId} must specify a non-empty "package" name.`)
    }
    if (!isNonEmptyString(entry.tracking)) {
      errors.push(`${metadataPath}: ${ghsaId} must specify a non-empty "tracking" issue or document reference.`)
    }
    if (!isNonEmptyString(entry.reason)) {
      errors.push(`${metadataPath}: ${ghsaId} must specify a non-empty "reason".`)
    }
    if (entry.trackingUrl !== undefined && !isNonEmptyString(entry.trackingUrl)) {
      errors.push(`${metadataPath}: ${ghsaId} "trackingUrl" must be a non-empty string when provided.`)
    }
    if (!Array.isArray(entry.manifests) || entry.manifests.length === 0 || !entry.manifests.every(isNonEmptyString)) {
      errors.push(`${metadataPath}: ${ghsaId} must list at least one manifest path in "manifests".`)
    }
    if (entry.allowedPatchedVersions !== undefined) {
      if (!Array.isArray(entry.allowedPatchedVersions)
        || entry.allowedPatchedVersions.length === 0
        || !entry.allowedPatchedVersions.every(isNonEmptyString)) {
        errors.push(`${metadataPath}: ${ghsaId} "allowedPatchedVersions" must be a non-empty array of version strings.`)
      }
      if (!isNonEmptyString(entry.upstreamBlocker)) {
        errors.push(`${metadataPath}: ${ghsaId} must document a non-empty "upstreamBlocker" when "allowedPatchedVersions" is set.`)
      }
    }
    if (entry.disallowedBundlePackages !== undefined
      && (!Array.isArray(entry.disallowedBundlePackages)
        || entry.disallowedBundlePackages.length === 0
        || !entry.disallowedBundlePackages.every(isNonEmptyString))) {
      errors.push(`${metadataPath}: ${ghsaId} "disallowedBundlePackages" must be a non-empty array of package names.`)
    }
    if (entry.disallowedBundleMarkers !== undefined
      && (!Array.isArray(entry.disallowedBundleMarkers)
        || entry.disallowedBundleMarkers.length === 0
        || !entry.disallowedBundleMarkers.every(isNonEmptyString))) {
      errors.push(`${metadataPath}: ${ghsaId} "disallowedBundleMarkers" must be a non-empty array of marker strings.`)
    }

    if (!ignoredByGhsa.has(ghsaId)) {
      errors.push(`${metadataPath}: stale metadata entry for ${ghsaId} (tracking ${entry.tracking ?? 'unknown'}) — it is no longer listed in any manifest's pnpm.auditConfig.ignoreGhsas.`)
    }
  }

  for (const ghsaId of [...ignoredByGhsa.keys()].sort()) {
    const actualManifests = ignoredByGhsa.get(ghsaId)
    if (!Object.hasOwn(metadata, ghsaId)) {
      errors.push(`Undocumented ignored advisory ${ghsaId} in ${actualManifests.join(', ')}. Add tracking metadata to ${metadataPath}.`)
      continue
    }

    const entry = metadata[ghsaId]
    if (!isPlainObject(entry) || !Array.isArray(entry.manifests) || !entry.manifests.every(isNonEmptyString)) continue

    const documentedManifests = [...new Set(entry.manifests.map(normalizePosixPath))].sort()
    const missingFromMetadata = actualManifests.filter(item => !documentedManifests.includes(item))
    const staleInMetadata = documentedManifests.filter(item => !actualManifests.includes(item))

    if (missingFromMetadata.length > 0) {
      errors.push(`${ghsaId} (tracking ${formatTracking(entry)}): ignored in ${missingFromMetadata.join(', ')} but missing from ${metadataPath} "manifests".`)
    }
    if (staleInMetadata.length > 0) {
      errors.push(`${ghsaId} (tracking ${formatTracking(entry)}): ${metadataPath} lists ${staleInMetadata.join(', ')}, which no longer ignores ${ghsaId}.`)
    }

    entries.push({ ghsaId, manifests: actualManifests, metadata: entry })
  }

  return { errors, entries }
}

export function extractFirstPatchedVersion(vulnerability) {
  if (!isPlainObject(vulnerability)) return null
  const raw = vulnerability.first_patched_version
  if (isNonEmptyString(raw)) return raw.trim()
  if (isPlainObject(raw) && isNonEmptyString(raw.identifier)) return raw.identifier.trim()
  return null
}

export function evaluateAdvisoryResponse(entry, advisory, metadataPath = DEFAULT_METADATA_PATH) {
  const { ghsaId, manifests, metadata } = entry
  const tracking = formatTracking(metadata)
  const manifestList = manifests.join(', ')

  if (!isPlainObject(advisory)) {
    return {
      status: 'error',
      failures: [`${ghsaId} (tracking ${tracking}): GitHub Advisory API returned a non-object payload.`],
      notes: [],
    }
  }

  if (isNonEmptyString(advisory.ghsa_id) && advisory.ghsa_id.toLowerCase() !== ghsaId.toLowerCase()) {
    return {
      status: 'error',
      failures: [`${ghsaId} (tracking ${tracking}): GitHub Advisory API returned unexpected ghsa_id "${advisory.ghsa_id}".`],
      notes: [],
    }
  }

  if (isNonEmptyString(advisory.withdrawn_at)) {
    return {
      status: 'withdrawn',
      failures: [
        `${ghsaId} (${metadata.package}, tracking ${tracking}) was withdrawn on ${advisory.withdrawn_at.trim()}. Remove it from pnpm.auditConfig.ignoreGhsas in ${manifestList} and ${metadataPath}.`,
      ],
      notes: [],
    }
  }

  if (!Array.isArray(advisory.vulnerabilities)) {
    return {
      status: 'error',
      failures: [`${ghsaId} (tracking ${tracking}): GitHub Advisory API payload is missing a "vulnerabilities" array.`],
      notes: [],
    }
  }

  const npmVulnerabilities = advisory.vulnerabilities.filter((vuln) => {
    const ecosystem = vuln?.package?.ecosystem
    return !isNonEmptyString(ecosystem) || ecosystem.trim().toLowerCase() === 'npm'
  })

  const expectedPackage = metadata.package.trim().toLowerCase()
  const matchingVulnerabilities = npmVulnerabilities.filter((vuln) => {
    const pkgName = vuln?.package?.name
    return !isNonEmptyString(pkgName) || pkgName.trim().toLowerCase() === expectedPackage
  })

  if (advisory.vulnerabilities.length > 0 && matchingVulnerabilities.length === 0) {
    const observedPackages = advisory.vulnerabilities
      .map(vuln => `${vuln?.package?.ecosystem ?? 'unknown'}:${vuln?.package?.name ?? 'unknown'}`)
      .join(', ')
    return {
      status: 'mismatch',
      failures: [
        `${ghsaId} (tracking ${tracking}): metadata expects npm package "${metadata.package}", but advisory lists ${observedPackages}.`,
      ],
      notes: [],
    }
  }

  const allowedPatched = new Set((metadata.allowedPatchedVersions ?? []).map(version => version.trim()))
  const failures = []
  const notes = []

  for (const vuln of matchingVulnerabilities) {
    const firstPatched = extractFirstPatchedVersion(vuln)
    if (!firstPatched) continue

    const range = isNonEmptyString(vuln.vulnerable_version_range)
      ? ` (affected range ${vuln.vulnerable_version_range.trim()})`
      : ''

    if (allowedPatched.has(firstPatched)) {
      notes.push(
        `${ghsaId} (${metadata.package}, tracking ${tracking}): patched version ${firstPatched}${range} is currently blocked by upstream (${metadata.upstreamBlocker}).`,
      )
      continue
    }

    failures.push(
      `${ghsaId} (${metadata.package}, tracking ${tracking}) now lists first_patched_version ${firstPatched}${range}. Upgrade affected dependencies and remove the ignore from ${manifestList}.`,
    )
  }

  return {
    status: failures.length > 0 ? 'patched' : 'ok',
    failures,
    notes,
  }
}

export async function fetchAdvisory(ghsaId, {
  fetchImpl = globalThis.fetch,
  token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '',
  apiBaseUrl = DEFAULT_API_BASE_URL,
  timeoutMs = DEFAULT_TIMEOUT_MS,
} = {}) {
  if (typeof fetchImpl !== 'function') {
    throw new Error('Global fetch is unavailable; run with Node.js 22+ or inject a fetch implementation.')
  }

  const url = `${apiBaseUrl.replace(/\/+$/, '')}/advisories/${encodeURIComponent(ghsaId)}`
  const headers = {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'budds-ignored-advisory-guard',
  }
  if (isNonEmptyString(token)) {
    headers.Authorization = `Bearer ${token.trim()}`
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    let response
    try {
      response = await fetchImpl(url, { headers, signal: controller.signal })
    }
    catch (error) {
      const reason = error?.name === 'AbortError' ? `timed out after ${timeoutMs}ms` : error.message
      throw new Error(`Failed to fetch ${ghsaId} from ${url}: ${reason}`, { cause: error })
    }

    if (!response.ok) {
      const remaining = response.headers?.get?.('x-ratelimit-remaining')
      const rateLimitHint = (response.status === 403 || response.status === 429) && remaining === '0'
        ? ' (GitHub API rate limit exhausted; set GITHUB_TOKEN)'
        : ''
      throw new Error(`GitHub Advisory API returned HTTP ${response.status} ${response.statusText || ''}`.trim() + ` for ${ghsaId}${rateLimitHint}.`)
    }

    try {
      return await response.json()
    }
    catch (error) {
      if (error?.name === 'AbortError') {
        throw new Error(`Failed to read response body for ${ghsaId} from ${url}: timed out after ${timeoutMs}ms`, { cause: error })
      }
      throw new Error(`GitHub Advisory API returned invalid JSON for ${ghsaId}: ${error.message}`, { cause: error })
    }
  }
  finally {
    clearTimeout(timer)
  }
}

async function collectBundleFiles(directory) {
  const files = []
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const fullPath = path.join(directory, entry.name)
    if (entry.isDirectory()) {
      files.push(...await collectBundleFiles(fullPath))
    }
    else if (entry.isFile()) {
      const ext = path.extname(entry.name).toLowerCase()
      if (ext === '.map' || BUNDLE_CODE_EXTENSIONS.has(ext)) {
        files.push(fullPath)
      }
    }
  }
  return files.sort()
}

function buildPackagePatterns(pkgName) {
  const escaped = escapeRegExp(pkgName)
  return {
    sourceMapPath: new RegExp(`(?:^|/)(?:node_modules/(?:\\.pnpm/[^/]+/node_modules/)?)?${escaped}(?:/|$)`, 'i'),
    codeSpecifier: new RegExp(
      `(?:node_modules[/\\\\](?:\\.pnpm[/\\\\][^/\\\\"'\\s]+[/\\\\]node_modules[/\\\\])?${escaped}(?:[/\\\\]|["'\\s])|(?:\\b(?:from|import)\\s*|\\brequire\\s*\\(\\s*|\\bimport\\s*\\(\\s*)["']${escaped}(?:\\/|["']))`,
      'i',
    ),
  }
}

export async function scanBundleDirectory(bundlePath, checks) {
  const resolvedTarget = path.resolve(bundlePath)
  let info
  try {
    info = await stat(resolvedTarget)
  }
  catch (error) {
    throw new Error(`Bundle path is missing (${bundlePath}): ${error.message}`, { cause: error })
  }

  const files = info.isDirectory()
    ? await collectBundleFiles(resolvedTarget)
    : info.isFile()
      ? [resolvedTarget]
      : []
  const baseDir = info.isDirectory() ? resolvedTarget : path.dirname(resolvedTarget)

  if (files.length === 0) {
    throw new Error(`Bundle path ${bundlePath} contains no .js, .mjs, .cjs, or .map files to inspect.`)
  }

  const compiledChecks = checks.map(check => ({
    ...check,
    packageMatchers: (check.packages ?? []).map(pkg => ({ pkg, ...buildPackagePatterns(pkg) })),
    markers: check.markers ?? [],
  }))

  const findings = []
  for (const filePath of files) {
    const relativeFile = normalizePosixPath(path.relative(baseDir, filePath))
    const contents = await readFile(filePath, 'utf8')
    const ext = path.extname(filePath).toLowerCase()

    if (ext === '.map') {
      let sourceMap
      try {
        sourceMap = JSON.parse(contents)
      }
      catch {
        continue
      }
      const sources = Array.isArray(sourceMap.sources) ? sourceMap.sources : []
      for (const check of compiledChecks) {
        for (const { pkg, sourceMapPath } of check.packageMatchers) {
          const matchedSource = sources.find(source => typeof source === 'string' && sourceMapPath.test(normalizePosixPath(source)))
          if (matchedSource) {
            findings.push({
              ghsaId: check.ghsaId,
              tracking: check.tracking,
              package: pkg,
              file: relativeFile,
              detail: `source map references "${matchedSource}"`,
            })
          }
        }
      }
      continue
    }

    for (const check of compiledChecks) {
      for (const { pkg, codeSpecifier } of check.packageMatchers) {
        if (codeSpecifier.test(contents)) {
          findings.push({
            ghsaId: check.ghsaId,
            tracking: check.tracking,
            package: pkg,
            file: relativeFile,
            detail: `bundle code references package "${pkg}"`,
          })
        }
      }
      for (const marker of check.markers) {
        if (contents.includes(marker)) {
          findings.push({
            ghsaId: check.ghsaId,
            tracking: check.tracking,
            package: check.advisoryPackage,
            file: relativeFile,
            detail: `bundle code contains runtime marker "${marker}"`,
          })
        }
      }
    }
  }

  return { checkedFiles: files.length, findings }
}

export function parseArgs(args) {
  let metadataOnly = false
  let bundleDir = null
  let manifestFilter = null

  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (arg === '--metadata-only' || arg === '--offline') {
      metadataOnly = true
    }
    else if (arg === '--check-bundle') {
      const next = args[i + 1]
      if (!isNonEmptyString(next) || next.startsWith('--')) {
        throw new Error('--check-bundle requires a directory path.')
      }
      bundleDir = next
      i++
    }
    else if (arg === '--manifest') {
      const next = args[i + 1]
      if (!isNonEmptyString(next) || next.startsWith('--')) {
        throw new Error('--manifest requires a relative package.json path.')
      }
      const normalized = path.posix.normalize(normalizePosixPath(next.trim()))
      if (!normalized || normalized === '.' || normalized === '..' || normalized.startsWith('../') || path.posix.isAbsolute(normalized)) {
        throw new Error(`--manifest must be a relative path inside the repository (received "${next}").`)
      }
      manifestFilter = normalized
      i++
    }
    else {
      throw new Error(`Unknown argument "${arg}". Usage: node scripts/check-ignored-audit-advisories.mjs [--metadata-only | --check-bundle <dir> [--manifest <path>]]`)
    }
  }

  if (manifestFilter && !bundleDir) {
    throw new Error('--manifest can only be used together with --check-bundle.')
  }
  if (metadataOnly && bundleDir) {
    throw new Error('--metadata-only cannot be combined with --check-bundle.')
  }

  return { metadataOnly, bundleDir, manifestFilter }
}

export async function run(root, args = [], deps = {}) {
  const {
    fetchImpl = globalThis.fetch,
    token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '',
    apiBaseUrl = DEFAULT_API_BASE_URL,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    metadataPath = DEFAULT_METADATA_PATH,
    manifestPaths,
    stdout = process.stdout,
    stderr = process.stderr,
  } = deps

  const { metadataOnly, bundleDir, manifestFilter } = parseArgs(args)
  const { ignoredByGhsa, errors: manifestErrors, manifestPaths: discoveredManifests } = await collectIgnoredAdvisories(root, manifestPaths)
  const metadata = await loadAdvisoryMetadata(root, metadataPath)
  const { errors: metadataErrors, entries } = validateIgnoredAdvisoryMetadata(ignoredByGhsa, metadata, metadataPath)

  const structuralErrors = [...manifestErrors, ...metadataErrors]
  if (structuralErrors.length > 0) {
    stderr.write('[audit-advisory-guard] Metadata validation failed:\n')
    for (const error of structuralErrors) stderr.write(`- ${error}\n`)
    return 1
  }

  if (bundleDir) {
    if (manifestFilter && !discoveredManifests.includes(manifestFilter)) {
      stderr.write(
        `[audit-advisory-guard] Unknown --manifest "${manifestFilter}". Discovered manifests: ${discoveredManifests.join(', ')}.\n`,
      )
      return 1
    }

    const activeChecks = entries
      .filter(entry => !manifestFilter || entry.manifests.includes(manifestFilter))
      .filter(entry => (entry.metadata.disallowedBundlePackages?.length ?? 0) > 0 || (entry.metadata.disallowedBundleMarkers?.length ?? 0) > 0)
      .map(entry => ({
        ghsaId: entry.ghsaId,
        tracking: formatTracking(entry.metadata),
        advisoryPackage: entry.metadata.package,
        packages: entry.metadata.disallowedBundlePackages ?? [],
        markers: entry.metadata.disallowedBundleMarkers ?? [],
      }))

    if (activeChecks.length === 0) {
      stdout.write(`[audit-advisory-guard] Bundle reachability check skipped (no active ignored advisories with bundle constraints${manifestFilter ? ` for ${manifestFilter}` : ''}).\n`)
      return 0
    }

    const resolvedBundleDir = path.isAbsolute(bundleDir) ? bundleDir : path.join(root, bundleDir)
    const { checkedFiles, findings } = await scanBundleDirectory(resolvedBundleDir, activeChecks)
    if (findings.length > 0) {
      stderr.write(`[audit-advisory-guard] Disallowed ignored-advisory packages found in bundle ${bundleDir}:\n`)
      for (const finding of findings) {
        stderr.write(`- ${finding.ghsaId} (${finding.package}, tracking ${finding.tracking}): ${finding.file} — ${finding.detail}\n`)
      }
      return 1
    }

    const checkedLabels = [...new Set(activeChecks.flatMap(check => (
      check.packages.length > 0 ? check.packages : [check.advisoryPackage]
    )))].join(', ')
    stdout.write(`[audit-advisory-guard] Bundle reachability check passed (${checkedFiles} files in ${bundleDir}; none contained ${checkedLabels}).\n`)
    return 0
  }

  if (metadataOnly) {
    stdout.write(`[audit-advisory-guard] Metadata check passed (${entries.length} ignored advisories across ${discoveredManifests.length} manifests).\n`)
    return 0
  }

  if (entries.length === 0) {
    stdout.write(`[audit-advisory-guard] No ignored GHSAs configured across ${discoveredManifests.length} manifests.\n`)
    return 0
  }

  const failures = []
  const notes = []

  for (const entry of entries) {
    let advisory
    try {
      advisory = await fetchAdvisory(entry.ghsaId, { fetchImpl, token, apiBaseUrl, timeoutMs })
    }
    catch (error) {
      failures.push(`${entry.ghsaId} (tracking ${formatTracking(entry.metadata)}): ${error.message}`)
      continue
    }

    const evaluation = evaluateAdvisoryResponse(entry, advisory, metadataPath)
    failures.push(...evaluation.failures)
    notes.push(...evaluation.notes)
  }

  for (const note of notes) {
    stdout.write(`[audit-advisory-guard] Note: ${note}\n`)
  }

  if (failures.length > 0) {
    stderr.write('[audit-advisory-guard] Action required on ignored audit advisories:\n')
    for (const failure of failures) stderr.write(`- ${failure}\n`)
    return 1
  }

  stdout.write(`[audit-advisory-guard] Live advisory check passed (${entries.length} ignored advisories still unpatched and active).\n`)
  return 0
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = await run(fileURLToPath(new URL('../', import.meta.url)), process.argv.slice(2))
  }
  catch (error) {
    process.stderr.write(`[audit-advisory-guard] Fatal error: ${error.message}\n`)
    process.exitCode = 1
  }
}
