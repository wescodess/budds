# Continuous integration

Budds defines its repository-owned merge gate for `main` and `dev` in [`.github/workflows/test.yml`](../.github/workflows/test.yml). Independent quality, build, test, beta-gate, long-contract, calendar, and browser jobs start in parallel on GitHub-hosted runners rather than serializing behind `quality`, and converge at explicit aggregate gates (`Learn V2 beta gate`, `Learn V2 long contracts (Today Pointers)`, and `CI gate`).

## Required checks

The workflow runs these parallel stages and aggregate gates:

1. `security` (`Secret history scan`): a full-history Gitleaks scan that blocks committed credentials.
2. `quality` (`Lint, typecheck, and dependency audit`): single-Vue-runtime check, ignored-advisory metadata verification, production smoke fixture tests, CI test partition and ordinary-parity manifest completeness (`shared/ci-test-partitions.test.ts`), zero-warning ESLint + design ratchet (`pnpm lint:ci`), application and Convex-native typechecks (`pnpm typecheck` and `pnpm typecheck:convex`), and the root dependency audit.
3. `test-unit` (`Test (unit 1/3)`..`3/3`): three weighted parallel Vitest shards (dispatched via [`scripts/ci-test-partitions.mjs`](../scripts/ci-test-partitions.mjs) with `--testTimeout=30000`) covering all non-beta Convex, Nitro, shared, and script unit test suites (deduplicating the two long-contract files and the mandatory `learn-v2-beta-unit` scope so no unit test runs twice), plus pinned Learn parity golden replay on shard 3 (off the heaviest single-file critical path).
4. `test` (`Test (component|audio-component|audio-worker|laya-worker)`): parallel suites for Nuxt mounted components, the dedicated Audio Overview component harness, the Audio Workflow Worker, and the Laya evaluator Worker. The Laya shard runs its TypeScript contract tests and Python fake-backend service tests without Docker or model weights.
5. `build` (`Production build`): strict configuration validation, Cloudflare Pages production build, server bundle advisory check, and production smoke render, running in parallel with `quality` and the test suites.
6. `learn-v2-beta-*` + `learn-v2-beta` (`Learn V2 beta gate`): the production-like synthetic Phase 0-4 admission contract, co-scheduled alongside `test-unit` under the identical `classify` gate and required by both `Learn V2 beta gate` and `CI gate`:
   - `learn-v2-beta-unit` (`separation`, `measurement`, `core`): checks out the same default PR merge commit as `test-unit` and retains default Vitest timeouts; separates the two heaviest files (`convex/learnV2Separation.test.ts` and `convex/learnV2Measurement.e2e.test.ts`) onto distinct runners while `core` dynamically runs every remaining `test:learn-v2:unit` file (excluding the two long-contract files) via [`scripts/ci-test-partitions.mjs`](../scripts/ci-test-partitions.mjs). Because these files always run here whenever `test-unit` runs, they are deduplicated out of `test-unit`.
   - `learn-v2-beta-component-parity`: checks out the PR head commit with `fetch-depth: 0` for capability-off diff checks, runs `pnpm test:learn-v2:component`, verifies the partition, change-scope, and aggregate ordinary-parity inventory completeness (`shared/ci-test-partitions.test.ts`, `shared/ci-change-scope.test.ts`), replays D1 parent goldens (`tests/fixtures/c4-off-parity/d1.config.ts`), and executes capability-off parity `check` and `sentinels`.
   - `learn-v2-beta` (`Learn V2 beta gate`): stable aggregate gate job (`if: always()`) that fails if any beta partition fails, is cancelled, or is skipped.
7. `learn-v2-post-seal` (`Learn V2 long contracts (Post-Seal Transitions)`): runs `convex/learnV2PostSealTransitions.test.ts` sequentially (`--maxWorkers=1`, `--testTimeout=30000`).
8. `learn-v2-today-pointers-shards` + `learn-v2-today-pointers` (`Learn V2 long contracts (Today Pointers)`): runs `convex/learnV2TodayPointers.test.ts` across three duration-balanced parallel runners (`expiry-and-startable`, `pointers-a`, `pointers-b`) sourced from [`scripts/ci-test-partitions.mjs`](../scripts/ci-test-partitions.mjs). Each runner enforces `--maxWorkers=1` so tests sharing mutable fixtures or fake clocks (`vi.useFakeTimers()`) never run concurrently within a file. The aggregate gate `Learn V2 long contracts (Today Pointers)` (`if: always()`) fails if any shard fails, is cancelled, or is skipped.
9. `learn-v2-calendar` (`Learn V2 calendar admission gate`): the independent synthetic Calendar admission contract documented in [the Calendar gate](./qa/learn-v2-calendar-gate.md).
10. `learn-v2-browser` (`Learn browser journeys`): Playwright design-capture and Learn browser E2E journeys against a cached local Convex backend binary.
11. `burn-in` (`Scheduled burn-in`): ten repetitions of every test suite on the weekly schedule or manual dispatch.
12. `report` (`CI gate`): single aggregate merge gate (`if: always()`) requiring `security`, `quality`, and every child and aggregate job to report `success`; `skipped` is permitted **only** for `burn-in`.

The workflow uploads per-suite logs and retains the compiled Pages output for seven days. GitHub provides failed-check notifications; no Slack or email destination is configured.

## Partition manifest and parity completeness

All duration-balanced partitions are defined in one module, [`scripts/ci-test-partitions.mjs`](../scripts/ci-test-partitions.mjs), and verified automatically in both `quality` and `learn-v2-beta-parity` by [`shared/ci-test-partitions.test.ts`](../shared/ci-test-partitions.test.ts):

- **Today Pointers 3-slice completeness:** discovers all real Vitest cases in `convex/learnV2TodayPointers.test.ts` (`813+` cases) and proves via Vitest `-t` filtering that every current case and any synthetic newly added test name matches **exactly one** slice (zero drops, zero cross-slice duplicates) and no `describe` block with shared `beforeAll` fixtures is split across runners.
- **Learn V2 beta unit completeness:** resolves `package.json`'s `test:learn-v2:unit` scope dynamically and proves that every file (minus the two dedicated long-contract files) belongs to **exactly one** of `separation`, `measurement`, or `core`, with `convex/learnV2Separation.test.ts` and `convex/learnV2Measurement.e2e.test.ts` on distinct runners.
- **Combined-pipeline completeness & aggregate ordinary-parity inventory (`tests/support/ordinary-parity-setup.ts:24-33`):** because `ordinary-parity-setup.ts` skips its single-process cross-file check when `--shard` is active and returns early when `testNamePattern` (`-t`) is set, `shared/ci-test-partitions.test.ts` proves that `union(test-unit shards, learn-v2-beta-unit partitions, long-contract jobs)` covers 100% of `vitest.config.ts` unit test files with zero drops and zero duplicates, that every suite in `ordinaryParitySuites` exists on disk and executes in **exactly one** mandatory runner across the three `test-unit` shards (non-beta suites) and `learn-v2-beta-unit` (beta-scoped suites) without `-t`, and that `test-unit`, `learn-v2-beta-unit`, and the long-contract jobs share identical `classify` gating and default checkout ref.
- **Workflow topology invariants:** verifies that independent jobs do not serialize on `needs: quality`, aggregate gates preserve stable check names (`Learn V2 beta gate`, `Learn V2 long contracts (Today Pointers)`, `CI gate`) with `if: always()`, and `CI gate` permits `skipped` only for `burn-in`.

## Configuration boundary

CI uses visibly synthetic values so configuration and compilation can be tested without contacting providers or exposing deployment secrets. Those values must never be replaced with production credentials in the workflow file.

No GitHub Actions secrets are required for the current validation-only pipeline in this repository. Production deployment remains a separately authorized operation and uses the Cloudflare Pages, Convex, and Worker secrets documented in the [development guide](./development-guide.md). A passing CI build is not evidence that those production secrets, provider quotas, service bindings, or external integrations work.

If Gitleaks reports a committed credential, revoke or rotate it before treating deletion as remediation. Removing a value from the latest tree does not remove it from Git history; history rewriting is a separate, coordinated operation.

## Local parity

Run the non-deployment gate locally with:

```bash
pnpm verify
```

`pnpm verify` runs lint, the application and `convex/tsconfig.json` typechecks,
all test suites (including `shared/ci-test-partitions.test.ts`), and all dependency audits. To verify only the CI partition and parity completeness suite, run:

```bash
pnpm exec vitest run shared/ci-test-partitions.test.ts
```

To reproduce only the independent Calendar admission job, run:

```bash
pnpm verify:learn-v2-calendar
```

To validate only the Worker lockfile, run:

```bash
pnpm --dir workers/audio-overview audit
```

`pnpm build` intentionally requires every blocking Pages runtime value described
by `scripts/validate-env.mjs`, then strips secret-bearing environment variables
before compilation so private values cannot become bundled runtime defaults.
The generated artifact still requires its Cloudflare Pages secrets at runtime.

## Merge controls

Squash merging is the enabled pull-request merge method, and merged branches are deleted automatically. All changes to `dev` and `main` go through pull requests verified by the `CI gate` check (and its stable aggregate checks `Learn V2 beta gate` and `Learn V2 long contracts (Today Pointers)`).

## Troubleshooting

- Install failure during `postinstall`: confirm the synthetic global workflow environment is present; CI mode makes validation strict.
- Partition manifest failure (`shared/ci-test-partitions.test.ts`): run `pnpm exec vitest run shared/ci-test-partitions.test.ts` locally to inspect any dropped/duplicated Today Pointers case, beta partition drift, or ordinary-parity suite exclusion.
- Lint failure: fix the reported error or warning. The baseline is zero and must not be raised to merge new debt.
- Worker-only failure: reproduce with `node scripts/validate-env.mjs audio-workflow --strict`, `pnpm audio:workflow:typecheck`, and `pnpm audio:workflow:test` using non-production values.
- Build succeeds locally but fails remotely: compare Node 24, pnpm 9.12.3, lockfile state, and the strict environment-validation output.
