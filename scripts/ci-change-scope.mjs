import { execFileSync } from 'node:child_process'
import { appendFileSync, existsSync, realpathSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const defaultRoot = resolve(import.meta.dirname, '..')

export const INERT_ROOT_DOC_FILES = Object.freeze([
  'README.md',
  'AGENTS.md',
  'CLAUDE.md',
  'DESIGN.md',
  'CONTEXT.md',
])

const INERT_ROOT_DOC_SET = new Set(INERT_ROOT_DOC_FILES)

// Markdown documents read or hashed directly by automated CI tests.
// Editing any of these MUST run the full CI suite rather than the inert-doc fast path.
export const TEST_COUPLED_DOC_PATHS = Object.freeze([
  // Read by tests/component/learn-v2/phase-d-rendered-session-contracts-browser.test.ts
  'docs/design/learn-session-flow/decision.md',
  // Imported/read by convex/learnV2AssessmentLineage.test.ts and convex/learnV2Measurement.e2e.test.ts
  'docs/plans/learn-v2-c1-public-api-contract.md',
  // Read by convex/learnV2Measurement.e2e.test.ts
  'docs/qa/c4-read-path-audit.md',
  // SHA-256 hashed by scripts/learn-v2-scorer-corpus.mjs and tests/fixtures/learn-v2-scorer/corpus.test.mjs
  'docs/research/learn-anything-scorer-harness.md',
])

const TEST_COUPLED_DOC_SET = new Set(TEST_COUPLED_DOC_PATHS)

const DOCS_MARKDOWN_RE = /^docs\/(?:[^/]+\/)*[^/]+\.md$/u
const SKILL_MARKDOWN_RE = /^\.agents\/skills\/(?:[^/]+\/)*[^/]+\.md$/u
// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_RE = /[\u0000-\u001F\u007F]/u

/**
 * Returns true ONLY when `filePath` is a strictly safe, normalized POSIX path
 * inside the inert documentation allowlist. Fails closed on any traversal,
 * control character, non-markdown asset, or test-coupled document.
 * @param {unknown} filePath
 * @returns {boolean}
 */
export function isInertDocPath(filePath) {
  if (typeof filePath !== 'string' || filePath.length === 0) return false
  if (filePath.trim() !== filePath) return false
  if (CONTROL_CHAR_RE.test(filePath)) return false
  if (filePath.includes('\\') || filePath.startsWith('/') || filePath.includes('//')) return false

  const segments = filePath.split('/')
  if (segments.some(segment => segment.length === 0 || segment === '.' || segment === '..')) {
    return false
  }

  if (INERT_ROOT_DOC_SET.has(filePath)) {
    return true
  }

  if (TEST_COUPLED_DOC_SET.has(filePath)) {
    return false
  }

  if (DOCS_MARKDOWN_RE.test(filePath)) {
    // Reject hidden segments (e.g. `docs/.hidden/foo.md`) to fail closed on tooling files.
    return segments.slice(1).every(segment => !segment.startsWith('.'))
  }

  if (SKILL_MARKDOWN_RE.test(filePath)) {
    // Allow leading `.agents/skills`, reject any deeper hidden segments.
    return segments.slice(2).every(segment => !segment.startsWith('.'))
  }

  return false
}

/**
 * Deterministic, fail-closed CI change-scope classifier.
 *
 * @param {{
 *   eventName?: string | null,
 *   changedFiles?: readonly unknown[] | null,
 *   diffError?: string | null,
 *   requireParityEffort?: boolean | string | null,
 * }} input
 */
export function classifyChangeScope(input = {}) {
  const eventName = typeof input.eventName === 'string' ? input.eventName.trim() : ''

  if (eventName !== 'pull_request') {
    return {
      inertDocsOnly: false,
      reason: `non_pull_request_event:${eventName || 'unknown'}`,
      matchedInertFiles: [],
      nonInertFiles: [],
    }
  }

  const requireParityEffort = input.requireParityEffort === true
    || (typeof input.requireParityEffort === 'string' && input.requireParityEffort.trim().toLowerCase() === 'true')
  if (requireParityEffort) {
    return {
      inertDocsOnly: false,
      reason: 'learn_dark_merge_label_present',
      matchedInertFiles: [],
      nonInertFiles: [],
    }
  }

  if (input.diffError) {
    return {
      inertDocsOnly: false,
      reason: `git_diff_failed:${String(input.diffError).replace(/[\r\n]+/gu, ' ').trim()}`,
      matchedInertFiles: [],
      nonInertFiles: [],
    }
  }

  if (!Array.isArray(input.changedFiles) || input.changedFiles.length === 0) {
    return {
      inertDocsOnly: false,
      reason: 'empty_changed_files',
      matchedInertFiles: [],
      nonInertFiles: [],
    }
  }

  /** @type {string[]} */
  const matchedInertFiles = []
  /** @type {string[]} */
  const nonInertFiles = []

  for (const rawFile of input.changedFiles) {
    if (typeof rawFile === 'string' && isInertDocPath(rawFile)) {
      matchedInertFiles.push(rawFile)
    } else {
      nonInertFiles.push(typeof rawFile === 'string' ? rawFile : String(rawFile))
    }
  }

  if (nonInertFiles.length > 0) {
    return {
      inertDocsOnly: false,
      reason: `non_inert_files:${nonInertFiles.length}`,
      matchedInertFiles,
      nonInertFiles,
    }
  }

  return {
    inertDocsOnly: true,
    reason: `inert_docs_only:${matchedInertFiles.length}`,
    matchedInertFiles,
    nonInertFiles: [],
  }
}

/**
 * Reads changed files between `baseSha` and `headSha` using NUL-delimited
 * `--no-renames` diff so renamed code->doc files always surface both paths.
 * Fails closed by returning `{ error }` on any git or commit-resolution error.
 *
 * @param {{ baseSha?: string, headSha?: string, root?: string }} options
 * @returns {{ files: string[], error: string | null }}
 */
export function readChangedFilesFromGit(options = {}) {
  const root = options.root ? resolve(options.root) : defaultRoot
  const baseSha = typeof options.baseSha === 'string' ? options.baseSha.trim() : ''
  const headSha = typeof options.headSha === 'string' ? options.headSha.trim() : ''

  if (!/^[a-f0-9]{40}$/iu.test(baseSha) || !/^[a-f0-9]{40}$/iu.test(headSha)) {
    return { files: [], error: 'missing_or_invalid_sha' }
  }

  try {
    execFileSync('git', ['rev-parse', '--verify', `${baseSha}^{commit}`], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    execFileSync('git', ['rev-parse', '--verify', `${headSha}^{commit}`], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    const raw = execFileSync(
      'git',
      ['diff', '--name-only', '--no-renames', '-z', `${baseSha}...${headSha}`],
      {
        cwd: root,
        encoding: 'utf8',
        maxBuffer: 8 * 1024 * 1024,
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    )
    const files = raw.split('\0').filter(entry => entry.length > 0)
    return { files, error: null }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return { files: [], error: message }
  }
}

/**
 * Evaluates CI change scope from GitHub Actions environment variables.
 *
 * @param {{ env?: NodeJS.ProcessEnv, root?: string }} [options]
 */
export function evaluateGitHubActionScope(options = {}) {
  const env = options.env ?? process.env
  const root = options.root ? resolve(options.root) : defaultRoot
  const eventName = env.GITHUB_EVENT_NAME ?? ''

  if (eventName !== 'pull_request') {
    return classifyChangeScope({ eventName })
  }

  if (typeof env.PARITY_REQUIRE_EFFORT === 'string' && env.PARITY_REQUIRE_EFFORT.trim().toLowerCase() === 'true') {
    return classifyChangeScope({ eventName, requireParityEffort: true })
  }

  const diff = readChangedFilesFromGit({
    baseSha: env.PR_BASE_SHA ?? env.GITHUB_BASE_SHA,
    headSha: env.PR_HEAD_SHA ?? env.GITHUB_HEAD_SHA,
    root,
  })

  return classifyChangeScope({
    eventName,
    changedFiles: diff.files,
    diffError: diff.error,
    requireParityEffort: env.PARITY_REQUIRE_EFFORT,
  })
}

function main() {
  const result = evaluateGitHubActionScope()
  const inertFlag = result.inertDocsOnly ? 'true' : 'false'

  const outputPath = process.env.GITHUB_OUTPUT
  if (outputPath) {
    const safeReason = result.reason.replace(/[\r\n]+/gu, ' ').trim()
    appendFileSync(outputPath, `inert_docs_only=${inertFlag}\nreason=${safeReason}\n`, 'utf8')
  }

  const summaryPath = process.env.GITHUB_STEP_SUMMARY
  if (summaryPath) {
    const lines = [
      '## Change scope classification',
      '',
      `- Event: \`${process.env.GITHUB_EVENT_NAME || 'unknown'}\``,
      `- Inert docs only: \`${inertFlag}\``,
      `- Reason: \`${result.reason}\``,
      `- Matched inert files: ${result.matchedInertFiles.length}`,
      `- Non-inert files: ${result.nonInertFiles.length}`,
    ]
    if (result.nonInertFiles.length > 0) {
      lines.push(`- Sample non-inert paths: ${result.nonInertFiles.slice(0, 10).map(file => `\`${file}\``).join(', ')}`)
    }
    appendFileSync(summaryPath, `${lines.join('\n')}\n`, 'utf8')
  }

  process.stdout.write(`${JSON.stringify({
    inert_docs_only: result.inertDocsOnly,
    reason: result.reason,
    matched_inert_count: result.matchedInertFiles.length,
    non_inert_count: result.nonInertFiles.length,
  }, null, 2)}\n`)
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
