// @vitest-environment node
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  collectIgnoredAdvisories,
  discoverManifestPaths,
  evaluateAdvisoryResponse,
  extractFirstPatchedVersion,
  fetchAdvisory,
  parseArgs,
  run,
  scanBundleDirectory,
  validateIgnoredAdvisoryMetadata,
} from './check-ignored-audit-advisories.mjs'

const tempDirs = []
const repoRoot = fileURLToPath(new URL('../', import.meta.url))

afterEach(async () => {
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop(), { recursive: true, force: true })
  }
})

async function createFixtureRepo({ rootIgnore = [], workers = {}, metadata = {} } = {}) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'budds-advisory-guard-'))
  tempDirs.push(dir)

  await mkdir(path.join(dir, 'scripts'), { recursive: true })
  await writeFile(
    path.join(dir, 'package.json'),
    JSON.stringify({
      name: 'fixture-root',
      pnpm: rootIgnore ? { auditConfig: { ignoreGhsas: rootIgnore } } : undefined,
    }, null, 2),
  )

  for (const [workerName, ignoreGhsas] of Object.entries(workers)) {
    const workerDir = path.join(dir, 'workers', workerName)
    await mkdir(workerDir, { recursive: true })
    await writeFile(
      path.join(workerDir, 'package.json'),
      JSON.stringify({
        name: `fixture-${workerName}`,
        pnpm: ignoreGhsas ? { auditConfig: { ignoreGhsas } } : undefined,
      }, null, 2),
    )
  }

  await writeFile(
    path.join(dir, 'scripts/ignored-audit-advisories.json'),
    JSON.stringify(metadata, null, 2),
  )

  return dir
}

function createBufferStreams() {
  let out = ''
  let err = ''
  return {
    stdout: { write: (chunk) => { out += String(chunk) } },
    stderr: { write: (chunk) => { err += String(chunk) } },
    getOut: () => out,
    getErr: () => err,
  }
}

function jsonResponse(payload, { status = 200, statusText = 'OK', headers = {} } = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText,
    headers: {
      get: name => headers[name.toLowerCase()] ?? null,
    },
    json: async () => payload,
  }
}

describe('extractFirstPatchedVersion', () => {
  it('reads REST string and GraphQL object forms and treats empty/null as unpatched', () => {
    expect(extractFirstPatchedVersion({ first_patched_version: '4.0.8' })).toBe('4.0.8')
    expect(extractFirstPatchedVersion({ first_patched_version: ' 4.0.8 ' })).toBe('4.0.8')
    expect(extractFirstPatchedVersion({ first_patched_version: { identifier: '4.0.8' } })).toBe('4.0.8')
    expect(extractFirstPatchedVersion({ first_patched_version: null })).toBeNull()
    expect(extractFirstPatchedVersion({ first_patched_version: '' })).toBeNull()
    expect(extractFirstPatchedVersion({})).toBeNull()
  })
})

describe('parseArgs', () => {
  it('supports default, metadata-only, and bundle-check modes', () => {
    expect(parseArgs([])).toEqual({ metadataOnly: false, bundleDir: null, manifestFilter: null })
    expect(parseArgs(['--metadata-only'])).toEqual({ metadataOnly: true, bundleDir: null, manifestFilter: null })
    expect(parseArgs(['--offline'])).toEqual({ metadataOnly: true, bundleDir: null, manifestFilter: null })
    expect(parseArgs(['--check-bundle', 'dist/_worker.js', '--manifest', './package.json'])).toEqual({
      metadataOnly: false,
      bundleDir: 'dist/_worker.js',
      manifestFilter: 'package.json',
    })
  })

  it('rejects invalid flag combinations, path traversal, and unknown flags', () => {
    expect(() => parseArgs(['--unknown'])).toThrow(/Unknown argument/)
    expect(() => parseArgs(['--check-bundle'])).toThrow(/requires a directory path/)
    expect(() => parseArgs(['--manifest', 'package.json'])).toThrow(/together with --check-bundle/)
    expect(() => parseArgs(['--metadata-only', '--check-bundle', 'dist'])).toThrow(/cannot be combined/)
    expect(() => parseArgs(['--check-bundle', 'dist', '--manifest', '../package.json'])).toThrow(/relative path inside the repository/)
    expect(() => parseArgs(['--check-bundle', 'dist', '--manifest', '.'])).toThrow(/relative path inside the repository/)
    expect(() => parseArgs(['--check-bundle', 'dist', '--manifest', '/etc/package.json'])).toThrow(/relative path inside the repository/)
  })
})

describe('discoverManifestPaths and collectIgnoredAdvisories', () => {
  it('discovers root and worker manifests dynamically and collects ignores', async () => {
    const root = await createFixtureRepo({
      rootIgnore: ['GHSA-aaaa-bbbb-cccc', 'GHSA-1111-2222-3333'],
      workers: {
        'audio-overview': ['GHSA-aaaa-bbbb-cccc'],
        'laya-evaluator': ['GHSA-aaaa-bbbb-cccc'],
      },
    })

    const manifests = await discoverManifestPaths(root)
    expect(manifests).toEqual([
      'package.json',
      'workers/audio-overview/package.json',
      'workers/laya-evaluator/package.json',
    ])

    const { ignoredByGhsa, errors } = await collectIgnoredAdvisories(root, manifests)
    expect(errors).toEqual([])
    expect(ignoredByGhsa.get('GHSA-aaaa-bbbb-cccc')).toEqual([
      'package.json',
      'workers/audio-overview/package.json',
      'workers/laya-evaluator/package.json',
    ])
    expect(ignoredByGhsa.get('GHSA-1111-2222-3333')).toEqual(['package.json'])
  })

  it('rejects invalid and duplicate GHSA entries in package.json', async () => {
    const root = await createFixtureRepo({
      rootIgnore: ['not-a-ghsa', 'GHSA-aaaa-bbbb-cccc', 'GHSA-aaaa-bbbb-cccc'],
    })

    const { errors } = await collectIgnoredAdvisories(root)
    expect(errors).toEqual([
      expect.stringContaining('invalid GHSA ID "not-a-ghsa"'),
      expect.stringContaining('duplicate GHSA ID "GHSA-aaaa-bbbb-cccc"'),
    ])
  })
})

describe('validateIgnoredAdvisoryMetadata', () => {
  it('fails when an undocumented GHSA is added to ignoreGhsas', () => {
    const ignored = new Map([['GHSA-aaaa-bbbb-cccc', ['package.json']]])
    const { errors } = validateIgnoredAdvisoryMetadata(ignored, {})
    expect(errors).toEqual([
      expect.stringContaining('Undocumented ignored advisory GHSA-aaaa-bbbb-cccc in package.json'),
    ])
  })

  it('fails on stale metadata entries and manifest drift', () => {
    const ignored = new Map([
      ['GHSA-aaaa-bbbb-cccc', ['package.json', 'workers/audio-overview/package.json']],
    ])
    const metadata = {
      'GHSA-aaaa-bbbb-cccc': {
        package: 'picomatch',
        tracking: '#555',
        manifests: ['package.json', 'workers/laya-evaluator/package.json'],
        reason: 'Build tooling only.',
      },
      'GHSA-9999-8888-7777': {
        package: 'stale-pkg',
        tracking: '#999',
        manifests: ['package.json'],
        reason: 'No longer ignored.',
      },
    }

    const { errors } = validateIgnoredAdvisoryMetadata(ignored, metadata)
    expect(errors).toEqual(expect.arrayContaining([
      expect.stringContaining('stale metadata entry for GHSA-9999-8888-7777'),
      expect.stringContaining('ignored in workers/audio-overview/package.json but missing'),
      expect.stringContaining('lists workers/laya-evaluator/package.json, which no longer ignores GHSA-aaaa-bbbb-cccc'),
    ]))
  })

  it('requires upstreamBlocker whenever allowedPatchedVersions is specified', () => {
    const ignored = new Map([['GHSA-aaaa-bbbb-cccc', ['package.json']]])
    const metadata = {
      'GHSA-aaaa-bbbb-cccc': {
        package: 'ws',
        tracking: '#626',
        manifests: ['package.json'],
        reason: 'Bundled transitively.',
        allowedPatchedVersions: ['8.23.0'],
      },
    }

    const { errors } = validateIgnoredAdvisoryMetadata(ignored, metadata)
    expect(errors).toEqual([
      expect.stringContaining('must document a non-empty "upstreamBlocker"'),
    ])
  })

  it('reports a validation error instead of throwing when entry.manifests contains non-string elements', () => {
    const ignored = new Map([['GHSA-aaaa-bbbb-cccc', ['package.json']]])
    const metadata = {
      'GHSA-aaaa-bbbb-cccc': {
        package: 'picomatch',
        tracking: '#555',
        manifests: [null, 42],
        reason: 'Malformed manifests list.',
      },
    }

    const { errors } = validateIgnoredAdvisoryMetadata(ignored, metadata)
    expect(errors).toEqual([
      expect.stringContaining('must list at least one manifest path in "manifests"'),
    ])
  })
})

describe('evaluateAdvisoryResponse', () => {
  const baseEntry = {
    ghsaId: 'GHSA-fc5q-39xc-vjpf',
    manifests: ['package.json', 'workers/audio-overview/package.json'],
    metadata: {
      package: 'picomatch',
      tracking: '#555',
      trackingUrl: 'https://github.com/wescodess/budds/issues/555',
      manifests: ['package.json', 'workers/audio-overview/package.json'],
      reason: 'No patched version available.',
    },
  }

  it('passes when all matching npm vulnerabilities have null first_patched_version and advisory is active', () => {
    const result = evaluateAdvisoryResponse(baseEntry, {
      ghsa_id: 'GHSA-fc5q-39xc-vjpf',
      withdrawn_at: null,
      vulnerabilities: [
        {
          package: { ecosystem: 'npm', name: 'picomatch' },
          vulnerable_version_range: '<= 4.0.7',
          first_patched_version: null,
        },
        {
          package: { ecosystem: 'pip', name: 'picomatch' },
          vulnerable_version_range: '< 1.0.0',
          first_patched_version: '1.0.0',
        },
      ],
    })

    expect(result.status).toBe('ok')
    expect(result.failures).toEqual([])
  })

  it('fails with GHSA ID, version range, patched version, and tracking issue when any matching range gets patched', () => {
    const result = evaluateAdvisoryResponse(baseEntry, {
      ghsa_id: 'GHSA-fc5q-39xc-vjpf',
      withdrawn_at: null,
      vulnerabilities: [
        {
          package: { ecosystem: 'npm', name: 'picomatch' },
          vulnerable_version_range: '< 2.3.3',
          first_patched_version: null,
        },
        {
          package: { ecosystem: 'npm', name: 'picomatch' },
          vulnerable_version_range: '>= 4.0.0, <= 4.0.7',
          first_patched_version: '4.0.8',
        },
      ],
    })

    expect(result.status).toBe('patched')
    expect(result.failures).toHaveLength(1)
    expect(result.failures[0]).toContain('GHSA-fc5q-39xc-vjpf')
    expect(result.failures[0]).toContain('#555')
    expect(result.failures[0]).toContain('4.0.8')
    expect(result.failures[0]).toContain('>= 4.0.0, <= 4.0.7')
    expect(result.failures[0]).toContain('workers/audio-overview/package.json')
  })

  it('fails when an ignored advisory has been withdrawn', () => {
    const result = evaluateAdvisoryResponse(baseEntry, {
      ghsa_id: 'GHSA-fc5q-39xc-vjpf',
      withdrawn_at: '2026-11-18T15:38:56Z',
      vulnerabilities: [
        {
          package: { ecosystem: 'npm', name: 'picomatch' },
          vulnerable_version_range: '<= 4.0.7',
          first_patched_version: null,
        },
      ],
    })

    expect(result.status).toBe('withdrawn')
    expect(result.failures[0]).toContain('GHSA-fc5q-39xc-vjpf')
    expect(result.failures[0]).toContain('#555')
    expect(result.failures[0]).toContain('2026-11-18T15:38:56Z')
  })

  it('honors documented upstream-blocked patched versions while still failing on newer patched versions', () => {
    const blockedEntry = {
      ghsaId: 'GHSA-37g9-w4hg-h9qr',
      manifests: ['package.json'],
      metadata: {
        package: 'ws',
        tracking: '#626',
        manifests: ['package.json'],
        reason: 'Convex bundles ws internally.',
        allowedPatchedVersions: ['8.23.0'],
        upstreamBlocker: 'Waiting for convex to bundle ws >= 8.23.0.',
      },
    }

    const blockedResult = evaluateAdvisoryResponse(blockedEntry, {
      ghsa_id: 'GHSA-37g9-w4hg-h9qr',
      withdrawn_at: null,
      vulnerabilities: [
        {
          package: { ecosystem: 'npm', name: 'ws' },
          vulnerable_version_range: '< 8.23.0',
          first_patched_version: '8.23.0',
        },
      ],
    })
    expect(blockedResult.status).toBe('ok')
    expect(blockedResult.notes[0]).toContain('8.23.0')

    const newerPatchResult = evaluateAdvisoryResponse(blockedEntry, {
      ghsa_id: 'GHSA-37g9-w4hg-h9qr',
      withdrawn_at: null,
      vulnerabilities: [
        {
          package: { ecosystem: 'npm', name: 'ws' },
          vulnerable_version_range: '< 8.24.0',
          first_patched_version: '8.24.0',
        },
      ],
    })
    expect(newerPatchResult.status).toBe('patched')
    expect(newerPatchResult.failures[0]).toContain('8.24.0')
  })

  it('fails when advisory package metadata does not match GitHub API response', () => {
    const result = evaluateAdvisoryResponse(baseEntry, {
      ghsa_id: 'GHSA-fc5q-39xc-vjpf',
      withdrawn_at: null,
      vulnerabilities: [
        {
          package: { ecosystem: 'npm', name: 'different-package' },
          vulnerable_version_range: '< 1.0.0',
          first_patched_version: null,
        },
      ],
    })

    expect(result.status).toBe('mismatch')
    expect(result.failures[0]).toContain('expects npm package "picomatch"')
  })
})

describe('fetchAdvisory', () => {
  it('sends Authorization header only when token is present and surfaces rate-limit errors', async () => {
    const calls = []
    const mockFetch = vi.fn(async (url, init) => {
      calls.push({ url, init })
      return jsonResponse({ ghsa_id: 'GHSA-aaaa-bbbb-cccc', vulnerabilities: [] })
    })

    await fetchAdvisory('GHSA-aaaa-bbbb-cccc', { fetchImpl: mockFetch, token: 'secret-token' })
    expect(calls[0].url).toBe('https://api.github.com/advisories/GHSA-aaaa-bbbb-cccc')
    expect(calls[0].init.headers.Authorization).toBe('Bearer secret-token')

    await fetchAdvisory('GHSA-aaaa-bbbb-cccc', { fetchImpl: mockFetch, token: '' })
    expect(calls[1].init.headers.Authorization).toBeUndefined()

    const rateLimitedFetch = vi.fn(async () => jsonResponse(
      { message: 'API rate limit exceeded' },
      { status: 403, statusText: 'Forbidden', headers: { 'x-ratelimit-remaining': '0' } },
    ))
    await expect(
      fetchAdvisory('GHSA-aaaa-bbbb-cccc', { fetchImpl: rateLimitedFetch, token: '' }),
    ).rejects.toThrow(/HTTP 403 Forbidden.*rate limit exhausted/)

    const invalidJsonFetch = vi.fn(async () => ({
      ok: true,
      status: 200,
      statusText: 'OK',
      headers: { get: () => null },
      json: async () => { throw new SyntaxError('Unexpected token') },
    }))
    await expect(
      fetchAdvisory('GHSA-aaaa-bbbb-cccc', { fetchImpl: invalidJsonFetch, token: '' }),
    ).rejects.toThrow(/invalid JSON/)

    const abortingFetch = vi.fn(async (_url, init) => new Promise((_resolve, reject) => {
      init.signal.addEventListener('abort', () => {
        const error = new Error('The operation was aborted')
        error.name = 'AbortError'
        reject(error)
      })
    }))
    await expect(
      fetchAdvisory('GHSA-aaaa-bbbb-cccc', { fetchImpl: abortingFetch, token: '', timeoutMs: 10 }),
    ).rejects.toThrow(/timed out after 10ms/)

    const stalledBodyFetch = vi.fn(async (_url, init) => ({
      ok: true,
      status: 200,
      statusText: 'OK',
      headers: { get: () => null },
      json: () => new Promise((_resolve, reject) => {
        init.signal.addEventListener('abort', () => {
          const error = new Error('The operation was aborted')
          error.name = 'AbortError'
          reject(error)
        })
      }),
    }))
    await expect(
      fetchAdvisory('GHSA-aaaa-bbbb-cccc', { fetchImpl: stalledBodyFetch, token: '', timeoutMs: 15 }),
    ).rejects.toThrow(/Failed to read response body.*timed out after 15ms/)
  })
})

describe('run (end-to-end with mocked fetch and temp repos)', () => {
  it('passes offline metadata check against the actual repository manifests', async () => {
    const streams = createBufferStreams()
    const code = await run(repoRoot, ['--metadata-only'], {
      stdout: streams.stdout,
      stderr: streams.stderr,
    })

    expect(code).toBe(0)
    expect(streams.getErr()).toBe('')
    expect(streams.getOut()).toContain('Metadata check passed')
  })

  it('deduplicates GHSA API requests across manifests and passes when unpatched', async () => {
    const root = await createFixtureRepo({
      rootIgnore: ['GHSA-fc5q-39xc-vjpf'],
      workers: {
        'audio-overview': ['GHSA-fc5q-39xc-vjpf'],
      },
      metadata: {
        'GHSA-fc5q-39xc-vjpf': {
          package: 'picomatch',
          tracking: '#555',
          manifests: ['package.json', 'workers/audio-overview/package.json'],
          reason: 'Unpatched upstream.',
        },
      },
    })

    const mockFetch = vi.fn(async () => jsonResponse({
      ghsa_id: 'GHSA-fc5q-39xc-vjpf',
      withdrawn_at: null,
      vulnerabilities: [
        {
          package: { ecosystem: 'npm', name: 'picomatch' },
          vulnerable_version_range: '<= 4.0.7',
          first_patched_version: null,
        },
      ],
    }))

    const streams = createBufferStreams()
    const code = await run(root, [], {
      fetchImpl: mockFetch,
      token: 'ghs_test',
      stdout: streams.stdout,
      stderr: streams.stderr,
    })

    expect(code).toBe(0)
    expect(mockFetch).toHaveBeenCalledTimes(1)
    expect(streams.getOut()).toContain('Live advisory check passed')
  })

  it('fails with actionable diagnostics on patched release or API failure', async () => {
    const root = await createFixtureRepo({
      rootIgnore: ['GHSA-fc5q-39xc-vjpf', 'GHSA-gcqx-w48m-w2h4'],
      metadata: {
        'GHSA-fc5q-39xc-vjpf': {
          package: 'picomatch',
          tracking: '#555',
          manifests: ['package.json'],
          reason: 'Unpatched upstream.',
        },
        'GHSA-gcqx-w48m-w2h4': {
          package: 'deepmerge',
          tracking: 'docs/qa/dependency-audit-2026-11-05.md',
          manifests: ['package.json'],
          reason: 'Unpatched upstream.',
        },
      },
    })

    const mockFetch = vi.fn(async (url) => {
      if (url.endsWith('GHSA-fc5q-39xc-vjpf')) {
        return jsonResponse({
          ghsa_id: 'GHSA-fc5q-39xc-vjpf',
          withdrawn_at: null,
          vulnerabilities: [
            {
              package: { ecosystem: 'npm', name: 'picomatch' },
              vulnerable_version_range: '<= 4.0.7',
              first_patched_version: '4.0.8',
            },
          ],
        })
      }
      return jsonResponse({ message: 'Server error' }, { status: 502, statusText: 'Bad Gateway' })
    })

    const streams = createBufferStreams()
    const code = await run(root, [], {
      fetchImpl: mockFetch,
      token: '',
      stdout: streams.stdout,
      stderr: streams.stderr,
    })

    expect(code).toBe(1)
    expect(streams.getErr()).toContain('GHSA-fc5q-39xc-vjpf')
    expect(streams.getErr()).toContain('#555')
    expect(streams.getErr()).toContain('4.0.8')
    expect(streams.getErr()).toContain('GHSA-gcqx-w48m-w2h4')
    expect(streams.getErr()).toContain('HTTP 502 Bad Gateway')
  })

  it('passes cleanly with zero API calls when no advisories are ignored', async () => {
    const root = await createFixtureRepo({ rootIgnore: [], metadata: {} })
    const mockFetch = vi.fn()
    const streams = createBufferStreams()

    const code = await run(root, [], {
      fetchImpl: mockFetch,
      stdout: streams.stdout,
      stderr: streams.stderr,
    })

    expect(code).toBe(0)
    expect(mockFetch).not.toHaveBeenCalled()
    expect(streams.getOut()).toContain('No ignored GHSAs configured')
  })
})

describe('bundle reachability check', () => {
  it('detects disallowed packages in source maps, JS specifiers, and runtime markers', async () => {
    const root = await createFixtureRepo({
      rootIgnore: ['GHSA-fc5q-39xc-vjpf'],
      metadata: {
        'GHSA-fc5q-39xc-vjpf': {
          package: 'picomatch',
          tracking: '#555',
          manifests: ['package.json'],
          reason: 'Unreachable in runtime bundle.',
          disallowedBundlePackages: ['picomatch'],
          disallowedBundleMarkers: ['analyzeRepeatedExtglob'],
        },
      },
    })

    const cleanDir = path.join(root, 'dist-clean')
    await mkdir(cleanDir, { recursive: true })
    await writeFile(path.join(cleanDir, 'index.mjs'), 'export default { fetch() { return new Response("ok") } }\n')
    await writeFile(path.join(cleanDir, 'index.mjs.map'), JSON.stringify({ sources: ['../server/index.ts'] }))

    const cleanStreams = createBufferStreams()
    const cleanCode = await run(root, ['--check-bundle', 'dist-clean', '--manifest', 'package.json'], {
      stdout: cleanStreams.stdout,
      stderr: cleanStreams.stderr,
    })
    expect(cleanCode).toBe(0)
    expect(cleanStreams.getOut()).toContain('Bundle reachability check passed')

    const dirtyDir = path.join(root, 'dist-dirty')
    await mkdir(dirtyDir, { recursive: true })
    await writeFile(path.join(dirtyDir, 'chunk.mjs'), 'import pm from "picomatch"; function analyzeRepeatedExtglob() { return pm }\n')
    await writeFile(path.join(dirtyDir, 'chunk.mjs.map'), JSON.stringify({
      sources: ['../../node_modules/.pnpm/picomatch@4.0.7/node_modules/picomatch/lib/parse.js'],
    }))

    const dirtyStreams = createBufferStreams()
    const dirtyCode = await run(root, ['--check-bundle', 'dist-dirty', '--manifest', 'package.json'], {
      stdout: dirtyStreams.stdout,
      stderr: dirtyStreams.stderr,
    })
    expect(dirtyCode).toBe(1)
    expect(dirtyStreams.getErr()).toContain('GHSA-fc5q-39xc-vjpf')
    expect(dirtyStreams.getErr()).toContain('#555')
    expect(dirtyStreams.getErr()).toContain('source map references')
    expect(dirtyStreams.getErr()).toContain('bundle code references package "picomatch"')
    expect(dirtyStreams.getErr()).toContain('runtime marker "analyzeRepeatedExtglob"')
  })

  it('fails closed when bundle directory is missing or empty and skips when no bundle constraints apply', async () => {
    const emptyDir = await mkdtemp(path.join(os.tmpdir(), 'budds-empty-bundle-'))
    tempDirs.push(emptyDir)

    await expect(
      scanBundleDirectory(emptyDir, [{ ghsaId: 'GHSA-fc5q-39xc-vjpf', tracking: '#555', advisoryPackage: 'picomatch', packages: ['picomatch'], markers: [] }]),
    ).rejects.toThrow(/contains no \.js, \.mjs, \.cjs, or \.map files/)

    await expect(
      scanBundleDirectory(path.join(emptyDir, 'missing'), [{ ghsaId: 'GHSA-fc5q-39xc-vjpf', tracking: '#555', advisoryPackage: 'picomatch', packages: ['picomatch'], markers: [] }]),
    ).rejects.toThrow(/Bundle path is missing/)

    const root = await createFixtureRepo({
      rootIgnore: ['GHSA-gcqx-w48m-w2h4'],
      metadata: {
        'GHSA-gcqx-w48m-w2h4': {
          package: 'deepmerge',
          tracking: 'docs/qa/dependency-audit-2026-11-05.md',
          manifests: ['package.json'],
          reason: 'Build-time only.',
        },
      },
    })
    const streams = createBufferStreams()
    const code = await run(root, ['--check-bundle', 'nonexistent', '--manifest', 'package.json'], {
      stdout: streams.stdout,
      stderr: streams.stderr,
    })
    expect(code).toBe(0)
    expect(streams.getOut()).toContain('Bundle reachability check skipped')
  })

  it('normalizes ./-prefixed --manifest and fails closed on unknown manifests', async () => {
    const root = await createFixtureRepo({
      rootIgnore: ['GHSA-fc5q-39xc-vjpf'],
      metadata: {
        'GHSA-fc5q-39xc-vjpf': {
          package: 'picomatch',
          tracking: '#555',
          manifests: ['package.json'],
          reason: 'Unreachable in runtime bundle.',
          disallowedBundlePackages: ['picomatch'],
        },
      },
    })

    const cleanDir = path.join(root, 'dist-clean')
    await mkdir(cleanDir, { recursive: true })
    await writeFile(path.join(cleanDir, 'index.mjs'), 'export default {}\n')

    const dotSlashStreams = createBufferStreams()
    const dotSlashCode = await run(root, ['--check-bundle', 'dist-clean', '--manifest', './package.json'], {
      stdout: dotSlashStreams.stdout,
      stderr: dotSlashStreams.stderr,
    })
    expect(dotSlashCode).toBe(0)
    expect(dotSlashStreams.getOut()).toContain('Bundle reachability check passed')

    const unknownStreams = createBufferStreams()
    const unknownCode = await run(root, ['--check-bundle', 'dist-clean', '--manifest', 'workers/nonexistent/package.json'], {
      stdout: unknownStreams.stdout,
      stderr: unknownStreams.stderr,
    })
    expect(unknownCode).toBe(1)
    expect(unknownStreams.getErr()).toContain('Unknown --manifest "workers/nonexistent/package.json"')
    expect(unknownStreams.getErr()).toContain('package.json')
  })

  it('detects minified ESM imports and re-exports without whitespace', async () => {
    const bundleDir = await mkdtemp(path.join(os.tmpdir(), 'budds-minified-bundle-'))
    tempDirs.push(bundleDir)

    await writeFile(path.join(bundleDir, 'a.mjs'), 'import{isMatch}from"picomatch";export default isMatch\n')
    await writeFile(path.join(bundleDir, 'b.mjs'), 'export*from"picomatch"\n')
    await writeFile(path.join(bundleDir, 'c.mjs'), 'import"picomatch"\n')

    const { findings } = await scanBundleDirectory(bundleDir, [{
      ghsaId: 'GHSA-fc5q-39xc-vjpf',
      tracking: '#555',
      advisoryPackage: 'picomatch',
      packages: ['picomatch'],
      markers: [],
    }])

    expect(findings.map(finding => finding.file)).toEqual(['a.mjs', 'b.mjs', 'c.mjs'])
  })

  it('uses advisoryPackage as fallback label when only disallowedBundleMarkers are configured', async () => {
    const root = await createFixtureRepo({
      rootIgnore: ['GHSA-fc5q-39xc-vjpf'],
      metadata: {
        'GHSA-fc5q-39xc-vjpf': {
          package: 'picomatch',
          tracking: '#555',
          manifests: ['package.json'],
          reason: 'Marker-only check.',
          disallowedBundleMarkers: ['analyzeRepeatedExtglob'],
        },
      },
    })

    const cleanDir = path.join(root, 'dist-marker-only')
    await mkdir(cleanDir, { recursive: true })
    await writeFile(path.join(cleanDir, 'index.mjs'), 'export default {}\n')

    const streams = createBufferStreams()
    const code = await run(root, ['--check-bundle', 'dist-marker-only', '--manifest', 'package.json'], {
      stdout: streams.stdout,
      stderr: streams.stderr,
    })
    expect(code).toBe(0)
    expect(streams.getOut()).toContain('none contained picomatch')
  })
})
