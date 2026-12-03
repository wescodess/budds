# Capability-off parity

This gate checks the ordinary Learn paths in [#668](https://github.com/wescodess/budds/issues/668) against the dark-merge bar in [#642](https://github.com/wescodess/budds/issues/642). CI runs it in the required Learn V2 beta gate.

## Add an effort

1. Add a folder under `efforts/` for the PR or effort. Use `bootstrap` as an example.
2. Put case IDs, live registration IDs, and their success, refusal or disabled dispositions in `cases.json`. Add one matching function per case in `setup.ts`. Setup may call registered functions and create ordinary fixtures on the base. It returns serializable invocation inputs, such as Convex arguments and identity or an HTTP request. A cron always uses its registered arguments and runs without identity.
3. Cover each affected registration. Give each writer an accepted base case that commits field or queue changes. Include refusals separately. For a PR-only registration use `mode: "disabled"` and supply the exact disabled outcome and read trace. Capture checks that the registration is absent on the base. Replay requires zero writes and scheduled jobs and at most 16 ranges, 16 documents and 64 KiB of reads.
4. Capture after updating `origin/dev` and review the generated `golden.json`. Commit it with the definitions and setup. The `learn-dark-merge` label also requires a changed effort folder in CI.

```sh
git fetch origin dev
node tests/capability-off-parity/gate.mjs capture <effort>
node tests/capability-off-parity/gate.mjs check <effort>
node tests/capability-off-parity/gate.mjs sentinels
```

Capture streams the Git archive of the PR's merge base into a temporary directory and overlays this test harness. It reuses the installed dependencies when the manifests, lockfile and patches match. Otherwise it installs the archived dependencies with the frozen lockfile. The capture runs setup there and records the request, all committed root, component and system rows, storage blobs, ID and time allocators, and scheduled-job destinations. Both executions restore that state into a fresh backend. Check recaptures and compares the evidence before replaying on the PR. Repo-wide CI also replays the bootstrap at its recorded `dev` commit when there is no new effort.

## Unaffected dispositions

The gate enumerates the Convex registrations exposed by the loaded modules, the installed Better Auth component, `crons.ts` and the Convex HTTP router. Its scheduler inventory includes every registered mutation or action that could be a scheduled target. It also uses Nitro's generated handler registry, including configured handlers and middleware, and runs HTTP requests through the resulting Nitro application.

A disposition is computed from the pinned Git diff, registration metadata and a transitive module and Convex reference closure. A complete unchanged closure, or an empty runtime diff, supports an unaffected disposition. An unresolved import, dynamic or aliased function dispatch, opaque dependency, or reachable changed input requires an executed case. Removals fail. Shared bootstrap, config, schema and dependency changes have a deliberately broad impact. Existing schema fields and indexes must be preserved and additions to existing document objects must be optional.

## Evidence and boundaries

Replay compares outcomes, indexed ranges and document and byte counts, the complete persisted field diff, the scheduler queue and, for HTTP, status, headers and raw body bytes. Name one specific index in `compactRange` to permit one additional empty range with the same response, documents and bytes. The case must enter its registered handler. Time, randomness and the environment inputs used by the fixture are fixed. An unpinned environment read fails even when a handler falls back.

The fixture runs Convex and Nitro in process with synthetic inputs. Convex-test's document and byte accounting differs from hosted accounting. It leaves scheduled work in the queue and invokes worker cases independently against a captured snapshot. Uninstrumented Convex syscalls and Nuxt page rendering fail when a case reaches them. Production provider behavior, browser behavior, enabled-feature privacy and activation approval require their own evidence.

#620 and #624 can each port their scenario inputs and setup into an effort folder. Replace their independent inventory and costing logic with this gate. Keep their feature-specific lifecycle assertions as separate tests.
