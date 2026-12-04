# Capability-off parity

This gate checks the ordinary Learn paths in [#668](https://github.com/wescodess/budds/issues/668) against the dark-merge bar in [#642](https://github.com/wescodess/budds/issues/642). CI runs it in the required Learn V2 beta gate.

## Add an effort

1. Add a folder under `efforts/` for the PR or effort. Use `bootstrap` as an example.
2. Put case IDs, live registration IDs, and their success, refusal or disabled dispositions in `cases.json`. Add one matching function per case in `setup.ts`. Setup may call registered functions and create ordinary fixtures on the base. It returns serializable invocation inputs, such as Convex arguments and identity, an HTTP request, and optional declarative `outbound` synthetic HTTP responders (keyed by method + `url` or `urlPrefix`, replayed identically on base and PR). A cron always uses its registered arguments and runs without identity.
3. Cover each affected registration. Give each writer an accepted base case that commits field or queue changes, or a proved `inertWhileOff` case (see below). Include refusals separately. For a PR-only registration use `mode: "disabled"` and supply the exact disabled outcome and read trace. Capture checks that the registration is absent on the base. Replay requires zero writes and scheduled jobs and at most 16 ranges, 16 documents and 64 KiB of reads.
4. Optionally add `proved.ts` exporting `provedModules` for changed modules or builder wrappers (see below).
5. Capture after updating `origin/dev` and review the generated `golden.json`. Commit it with the definitions and setup. Merging `origin/dev` into an effort branch advances the merge-base, so recapture that effort's `golden.json` whenever the merge-base moves. The `learn-dark-merge` label also requires a changed effort folder in CI. When a PR edits shared harness files under `tests/capability-off-parity/` outside `efforts/`, `gate.mjs check` re-verifies `bootstrap` and every other committed effort against their recorded bases in addition to the active effort.

```sh
git fetch origin dev
node tests/capability-off-parity/gate.mjs capture <effort>
node tests/capability-off-parity/gate.mjs check <effort>
node tests/capability-off-parity/gate.mjs sentinels
```

Capture streams the Git archive of the PR's merge base into a temporary directory and overlays this test harness. It reuses the installed dependencies when the manifests, lockfile and patches match. Otherwise it installs the archived dependencies with the frozen lockfile. The capture runs setup there and records the request, all committed root, component and system rows, storage blobs, ID and time allocators, and scheduled-job destinations. Both executions restore that state into a fresh backend. Check recaptures and compares the evidence before replaying on the PR. Repo-wide CI also replays the bootstrap at its recorded `dev` commit when there is no new effort.

## Inert writers

A base-existing writer that cannot write while capabilities are off can declare `inertWhileOff: { reason }` on its case instead of a persisted-write case. The case must target an existing Convex function (directly, by cron or by scheduled entry) and must not use `disabled`, `compactRange` or `allowReadSavings`. Capture accepts it only when the base run has zero writes, scheduled jobs, field changes, queue entries and outbound requests, and one proof holds. The proof is recorded in `golden.json`.

- (a) The base returns an allowlisted capability-disabled envelope (`DISABLED_RESPONSES` in `inert.ts`). A `version` slot accepts only a short version token.
- (b) The function's argument validator requires a `v.id()` of a measurement-plane table, and the case passes a syntactically valid ID for that table that the captured state does not hold.
- (c) The writer's resolved call graph touches only measurement-plane tables and never inserts, so it can act only on rows ordinary state cannot hold. File storage, component calls, scheduler cancellations, system table access, opaque dependencies, unresolved dispatch, dynamic table names, actions (direct or scheduled), an ordinary-table ID argument or any ordinary table fail. The graph must touch at least one measurement-plane table.

Measurement-plane tables are the root schema tables matching `isLearnMeasurementCollection`. Replay requires zero effects on the PR, the exact base outcome and reads, and the same proof on the PR: the envelope stays allowlisted, the ID stays required, or the call graph stays measurement-only. The bootstrap covers all three with `discoverReports`, `invalidateFamily` and the `purge expired Learn V2 response rejections` cron.

## Proved modules and wrappers

An effort's `proved.ts` registers modules whose base and PR behaviour an equivalence suite compares, so call sites that reach a changed module only through proved exports keep an unaffected disposition. Each case names an `export` and runs on a fresh backend with optional `setup`.

- A value export without a handler is compared as plain data. Validators compare by their JSON.
- A function export needs a `handler(ctx, args, target)` and a `kind`. The probe registers through the generated builder, receives the export as `target`, and must call it in every entered case.
- A builder export listed in `builders` is the wrapper itself. Its handler registers through the wrapper on the PR and through `convex/_generated/server` on the base, including after the wrapper lands on `dev`. Each exported builder kind needs a handler error, an argument validation rejection and its kind's floor: an indexed read for queries, plus a persisted field write and a scheduled job for mutations, or a returned result and a scheduled job for actions.

Replay compares outcome, reads with index names, writes, persisted fields, scheduler queue, outbound requests, errors, handler entry, and argument and return validators. A wrapper that adds one empty indexed read declares it as `extraRead: { component, source }`. That read is charged as one `compactRange` allowance to the suite and to every case whose entry reaches the module through a proved export.

The gate prints every call site that reaches a proved module and the exports it uses. An entry is unaffected through a proved module only when every export it uses has passing suite evidence. An entry whose only change is swapping a generated builder import for the same kind from a proved wrapper stays unaffected. A changed handler, an export without suite cases, a builder kind the suite leaves out, or a module with no suite still needs an executed case. Runtime-string function-reference factories such as `makeFunctionReference(name)` stay unresolved.

## Unaffected dispositions

The gate enumerates the Convex registrations exposed by the loaded modules, the installed Better Auth component (excluding test-only helpers), `crons.ts` and the Convex HTTP router. Its scheduler inventory includes internal mutations and actions that can be scheduled without user identity—each internal mutation/action therefore also registers a `scheduled:<id>` entry that requires its own executed case when affected or PR-only. It also uses Nitro's live handler registry, configured middleware, plugins, modules, error handlers and auto-import map (`unimport`), and runs HTTP requests through the resulting Nitro application. Better Auth's Nitro proxy (`api/auth/[...all]`) is treated as read-only at the Nitro layer because it forwards auth requests to Convex HTTP routes (`convex-http:GET|POST /api/auth/*`), which enforce writer coverage on the Convex side.

A disposition is computed from the pinned Git diff, registration metadata and an export-scoped transitive module and Convex reference closure. A complete unchanged closure, or an empty runtime diff, supports an unaffected disposition. Root docs (`CONTEXT.md`, `DESIGN.md`, `README.md` and similar), agent and editor folders, `_bmad-output/`, lint and Playwright configs, and other non-runtime tooling files are not runtime inputs. Unknown root files and runtime configs such as `nuxt.config.ts`, `package.json`, `tsconfig.json` and `wrangler.*` still have a global impact. An unresolved import, dynamic/aliased/destructured function dispatch, opaque dependency, or reachable changed input requires an executed case. Removals fail. Shared bootstrap, auth config, Nitro plugin/module, non-additive schema and dependency changes have a global impact; additive-only `convex/schema.ts` edits (preserving existing tables, indexes and fields while permitting optional object fields and widened unions/arrays/records) scope to functions touching modified tables or indexes. A new top-level `v.optional(...)` field alone does not modify its table. A required field, a changed or widened validator, a removed field or an index change still does, and code that reads the new field is affected by its own change.

A changed Convex or shared module is compared with its base by emitted JavaScript, so comments, formatting and type-only edits do not count. Each function declaration and registration is a separate unit. An entry changes when its own declaration (including validators), an in-file symbol it reaches, a rebound import it uses, or module-scope mutable state shared with a changed function differs. Any other top-level statement change, including a constant, a side effect, module evaluation order or an `export *` re-export, changes the whole file. A new file or a file with no base counterpart is changed as a whole. Sentinels resolve literal function names against the head's live Convex registry.

## Evidence and boundaries

Replay compares outcomes, indexed ranges and document and byte counts, captured outbound HTTP requests (ordered method, URL, sorted headers and raw body bytes; disabled cases require `outbound: []`), the complete persisted field diff, the scheduler queue and, for HTTP, status, headers and raw body bytes. Exact parity is the default required by `#668`. Two narrow, explicitly declared opt-ins handle legitimate dark-merge patterns without relaxing output or write parity: `compactRange` (up to 16 distinct named indexes, with optional `maxExtra` for multi-RPC routes) permits bounded empty named-index checks with identical response, documents and bytes (for example, a capability-off guard or empty index probe across multiple RPCs), and `allowReadSavings: { reason }` permits strictly non-increasing subset reads on the same exact indexes when an optimization removes redundant reads on the ordinary path while keeping outcome, outbound requests, writes, persisted fields and scheduler queue identical. The case must enter its registered handler. Time, randomness and the environment inputs used by the fixture are fixed. An unpinned environment read fails even when a handler falls back.

The fixture runs Convex and Nitro in process with synthetic inputs. Convex-test's document and byte accounting differs from hosted accounting. It leaves scheduled work in the queue and invokes worker cases independently against a captured snapshot. Uninstrumented Convex syscalls and Nuxt page rendering fail when a case reaches them. Production provider behavior, browser behavior, enabled-feature privacy and activation approval require their own evidence.

#620 and #624 can each port their scenario inputs and setup into an effort folder. Replace their independent inventory and costing logic with this gate. Keep their feature-specific lifecycle assertions as separate tests.

Proofs are as strong as their inputs. An equivalence suite proves only the inputs it runs, and an `inertWhileOff` proof (b) or (c) trusts that ordinary state holds no measurement-plane rows (`assertOrdinaryState`) and that IDs are not forged through untyped casts.
