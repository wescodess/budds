import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, test } from 'vitest'
import {
  INERT_ROOT_DOC_FILES,
  TEST_COUPLED_DOC_PATHS,
  classifyChangeScope,
  evaluateGitHubActionScope,
  isInertDocPath,
  readChangedFilesFromGit,
} from '../scripts/ci-change-scope.mjs'

describe('CI change-scope classifier (branch-protection-safe inert-doc fast path)', () => {
  test('allows strictly inert root prose docs, docs/**/*.md, and .agents/skills/**/*.md on pull_request', () => {
    const inertFiles = [
      ...INERT_ROOT_DOC_FILES,
      'docs/agents/neon-dev-guardrails.md',
      'docs/plans/some-future-plan.md',
      'docs/qa/some-notes.md',
      'docs/README.md',
      '.agents/skills/review-gate/SKILL.md',
      '.agents/skills/code-review/references/checklist.md',
    ]

    for (const file of inertFiles) {
      expect(isInertDocPath(file), `expected inert: ${file}`).toBe(true)
    }

    const result = classifyChangeScope({
      eventName: 'pull_request',
      changedFiles: inertFiles,
    })
    expect(result.inertDocsOnly).toBe(true)
    expect(result.nonInertFiles).toEqual([])
    expect(result.matchedInertFiles).toEqual(inertFiles)
  })

  test('fails closed for non-pull_request events even when only inert docs changed', () => {
    for (const eventName of ['push', 'schedule', 'workflow_dispatch', 'pull_request_target', 'merge_group', '']) {
      const result = classifyChangeScope({
        eventName,
        changedFiles: ['CONTEXT.md', 'docs/agents/foo.md'],
      })
      expect(result.inertDocsOnly, `expected false for event "${eventName}"`).toBe(false)
      expect(result.reason).toContain('non_pull_request_event')
    }
  })

  test('fails closed on mixed doc + code edits, workflows, scripts, configs, and non-.md design/operation assets', () => {
    const nonInertPaths = [
      '.github/workflows/test.yml',
      '.github/workflows/pr-title.yml',
      'scripts/ci-change-scope.mjs',
      'scripts/ci-test-partitions.mjs',
      'app/pages/index.vue',
      'convex/schema.ts',
      'convex/learnV2Today.ts',
      'server/api/health.get.ts',
      'shared/learn-m2-capabilities.ts',
      'tests/capability-off-parity/gate.mjs',
      'e2e/learn-v2-journey.spec.ts',
      'workers/audio-overview/src/index.ts',
      'package.json',
      'pnpm-lock.yaml',
      'vitest.config.ts',
      'nuxt.config.ts',
      'docs/design/foo/approved.html',
      'docs/design/ratchet-baseline.json',
      'docs/design/surfaces/learn-session-flow.json',
      'docs/operations/adaptive-learn-activation-approval.v1.json',
      'docs/diagram.svg',
      'docs/agents/helper.ts',
      'docs/agents/helper.mjs',
      'docs/agents/config.yml',
      'docs/agents/config.yaml',
      'docs/agents/readme.MD',
      'docs/agents/page.mdx',
      '.agents/skills/review-gate/script.mjs',
      '.agents/skills/review-gate/template.json',
      'CONTRIBUTING.md',
      'SECURITY.md',
      'README.MD',
      ...TEST_COUPLED_DOC_PATHS,
    ]

    for (const file of nonInertPaths) {
      expect(isInertDocPath(file), `expected non-inert: ${file}`).toBe(false)
      const mixed = classifyChangeScope({
        eventName: 'pull_request',
        changedFiles: ['CONTEXT.md', file],
      })
      expect(mixed.inertDocsOnly, `mixed edit with ${file} must fail closed`).toBe(false)
      expect(mixed.nonInertFiles).toEqual([file])
    }
  })

  test('fails closed on empty file list, diff errors, path traversal, hidden segments, and control characters', () => {
    expect(classifyChangeScope({ eventName: 'pull_request', changedFiles: [] }).inertDocsOnly).toBe(false)
    expect(classifyChangeScope({ eventName: 'pull_request', changedFiles: null }).inertDocsOnly).toBe(false)
    expect(classifyChangeScope({
      eventName: 'pull_request',
      changedFiles: ['CONTEXT.md'],
      diffError: 'fatal: bad revision',
    }).inertDocsOnly).toBe(false)

    const weirdPaths = [
      '',
      '../README.md',
      './README.md',
      '/README.md',
      'docs/../package.json',
      'docs/agents/../design/foo/approved.html',
      'docs/agents/./foo.md',
      'docs//foo.md',
      'docs\\foo.md',
      'docs/.hidden/foo.md',
      '.agents/skills/.hidden/SKILL.md',
      '.agents/README.md',
      ' README.md',
      'README.md ',
      'README.md\n',
      'docs/foo.md\u0000.ts',
    ]

    for (const weird of weirdPaths) {
      expect(isInertDocPath(weird), `expected rejection for weird path ${JSON.stringify(weird)}`).toBe(false)
      const result = classifyChangeScope({
        eventName: 'pull_request',
        changedFiles: [weird],
      })
      expect(result.inertDocsOnly).toBe(false)
    }
  })

  test('real git diff evaluation handles pure-doc PRs, code->doc renames (--no-renames), push events, and bad SHAs', async () => {
    const repo = await mkdtemp(join(tmpdir(), 'budds-scope-git-'))
    const git = (...args: string[]) => execFileSync('git', args, {
      cwd: repo,
      encoding: 'utf8',
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: 'Test',
        GIT_AUTHOR_EMAIL: 'test@example.invalid',
        GIT_COMMITTER_NAME: 'Test',
        GIT_COMMITTER_EMAIL: 'test@example.invalid',
      },
    }).trim()

    try {
      git('init', '-b', 'dev')
      await mkdir(join(repo, 'app'), { recursive: true })
      await mkdir(join(repo, 'docs/agents'), { recursive: true })
      await writeFile(join(repo, 'CONTEXT.md'), '# Initial\n')
      await writeFile(join(repo, 'app/sample.ts'), 'export const value = 1\n')
      git('add', '.')
      git('commit', '-m', 'chore: base commit')
      const baseSha = git('rev-parse', 'HEAD')

      // 1. Pure inert-doc commit
      await writeFile(join(repo, 'CONTEXT.md'), '# Updated\n')
      await writeFile(join(repo, 'docs/agents/notes.md'), '# Notes\n')
      git('add', '.')
      git('commit', '-m', 'docs: update context and notes')
      const docOnlyHead = git('rev-parse', 'HEAD')

      const docOnlyPr = evaluateGitHubActionScope({
        root: repo,
        env: {
          GITHUB_EVENT_NAME: 'pull_request',
          PR_BASE_SHA: baseSha,
          PR_HEAD_SHA: docOnlyHead,
        },
      })
      expect(docOnlyPr.inertDocsOnly).toBe(true)
      expect(docOnlyPr.matchedInertFiles.sort()).toEqual(['CONTEXT.md', 'docs/agents/notes.md'])

      // Same commit on `push` MUST fail closed (run full CI on dev/main pushes).
      const docOnlyPush = evaluateGitHubActionScope({
        root: repo,
        env: {
          GITHUB_EVENT_NAME: 'push',
          PR_BASE_SHA: baseSha,
          PR_HEAD_SHA: docOnlyHead,
        },
      })
      expect(docOnlyPush.inertDocsOnly).toBe(false)

      // 1b. Adding `learn-dark-merge` label forces full CI so PARITY_REQUIRE_EFFORT runs;
      // removing the label restores fast path; synchronizing another inert doc commit while labeled stays full CI.
      const labeledPr = evaluateGitHubActionScope({
        root: repo,
        env: {
          GITHUB_EVENT_NAME: 'pull_request',
          PR_BASE_SHA: baseSha,
          PR_HEAD_SHA: docOnlyHead,
          PARITY_REQUIRE_EFFORT: 'true',
        },
      })
      expect(labeledPr.inertDocsOnly).toBe(false)
      expect(labeledPr.reason).toBe('learn_dark_merge_label_present')

      const unlabeledPr = evaluateGitHubActionScope({
        root: repo,
        env: {
          GITHUB_EVENT_NAME: 'pull_request',
          PR_BASE_SHA: baseSha,
          PR_HEAD_SHA: docOnlyHead,
          PARITY_REQUIRE_EFFORT: 'false',
        },
      })
      expect(unlabeledPr.inertDocsOnly).toBe(true)

      await writeFile(join(repo, 'docs/agents/notes.md'), '# Notes v2\n')
      git('add', 'docs/agents/notes.md')
      git('commit', '-m', 'docs: synchronize notes while dark-merge labeled')
      const syncedDocHead = git('rev-parse', 'HEAD')

      const syncedLabeledPr = evaluateGitHubActionScope({
        root: repo,
        env: {
          GITHUB_EVENT_NAME: 'pull_request',
          PR_BASE_SHA: baseSha,
          PR_HEAD_SHA: syncedDocHead,
          PARITY_REQUIRE_EFFORT: 'true',
        },
      })
      expect(syncedLabeledPr.inertDocsOnly).toBe(false)
      expect(syncedLabeledPr.reason).toBe('learn_dark_merge_label_present')

      // 2. Rename code -> docs MUST surface original code path via --no-renames and fail closed.
      git('mv', 'app/sample.ts', 'docs/agents/sample.md')
      git('commit', '-m', 'docs: move sample file')
      const renameHead = git('rev-parse', 'HEAD')

      const renamePr = evaluateGitHubActionScope({
        root: repo,
        env: {
          GITHUB_EVENT_NAME: 'pull_request',
          PR_BASE_SHA: docOnlyHead,
          PR_HEAD_SHA: renameHead,
        },
      })
      expect(renamePr.inertDocsOnly).toBe(false)
      expect(renamePr.nonInertFiles).toContain('app/sample.ts')

      // 3. Invalid or unknown SHA MUST fail closed.
      const invalidSha = readChangedFilesFromGit({
        root: repo,
        baseSha: 'not-a-sha',
        headSha: docOnlyHead,
      })
      expect(invalidSha.error).toBe('missing_or_invalid_sha')

      const missingSha = evaluateGitHubActionScope({
        root: repo,
        env: {
          GITHUB_EVENT_NAME: 'pull_request',
          PR_BASE_SHA: '0'.repeat(40),
          PR_HEAD_SHA: docOnlyHead,
        },
      })
      expect(missingSha.inertDocsOnly).toBe(false)
      expect(missingSha.reason).toContain('git_diff_failed')
    } finally {
      await rm(repo, { recursive: true, force: true })
    }
  })
})
