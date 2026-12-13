# Neon dev guardrails (Astra 6.3 -> Neon Immunity System)

Mandatory pre-flight checklist and closed-loop anti-regression ledger for every `gemini-4-neon` (`antigravity`) development and fix task. Its goal is to prevent recurring defect families identified during prior reviews from ever reaching review a second time.

## Pre-flight & pre-push self-audit protocol

1. **Read before editing:** Every `gemini-4-neon` implementer or fixer brief must read this file before changing code.
2. **Pre-push self-audit (required before Astra 6.3 review):** Include the concise `G-01`..`G-08` Guardrail Self-Audit table below in the PR description or round handoff alongside the [review-gate pre-push proof gate](../../.agents/skills/review-gate/SKILL.md#pre-push-proof-gate). Mark every applicable row `PASS` with exact proof (test/command/artifact check) or `N/A` with a one-line reason. Never skip rows silently.
3. **Closed-loop promotion rule:** After every confirmed Astra finding:
   - **Code/automation first:** Promote the defect into an automated test, lint rule, ratchet, or build-artifact assertion so regressions fail deterministically in CI.
   - **Ledger second (anti-bloat):** Update this ledger *only* when the finding exposes a genuinely new recurring error class or sharpens an existing `G-01`..`G-08` invariant. Refine an existing family rather than adding duplicate bullets.

## Recurring defect families (`G-01`..`G-08`)

### `G-01` Live canonical authority over cached snapshots (`#845`, `#848`, `#855`, `#846`, `#847`)

- **Rule:** Never trust cached `permitted` or `T0` flags, and never delete a cache row to withdraw rights. Use **one** unified canonical authority engine (never a separate rollback-only shadow authority), persist canonical withdrawal tombstones or revisions **before** checking candidate revisions, version pre-I/O observations uniformly, enforce live suppression at *every* read, generation, publication, start, promotion, export, and rollback boundary (sweeping every disclosure surface including Evidence Drawer `learnAdaptiveEvidence.ts` and digestless legacy web snapshots), re-check live authority, cohort entitlement, capability flags, live provider-enablement switches (`LEARN_V2_SESSION_CONTENT_PROVIDER_ENABLED` / `job.providerEnabled`), source rights, frozen evidence, lease ownership, and account deletion state transactionally immediately before **every** external call and atomic commit in a multi-call pipeline across **both routed and unrouted** Phase D paths (gated on stored Phase D provenance, independent of routing flags; Call 2+ never inherits Call 1's pre-dispatch authorization), validate **both** submitted and redirected fetched URL/hash identities, and immediately wipe hydrated client state on `{ enabled: false }` or pilot refusal.
- **Failure signature:** Revoked/suppressed sources, retired pilots, deleted accounts, disabled provider flags, or mutated excerpts keep passing cached flag checks, diverge through a rollback-only shadow authority, discard withdrawals on concurrent candidate removal, dispatch Call 1/2/3 on unrouted Phase D or stale Call 1 authorization, survive a redirect to a suppressed target, leak through Evidence Drawer or digestless legacy snapshots, or linger in hydrated UI state after disablement/refusal.
- **Required pre-push proof:** Automated test revoking/suppressing a previously permitted or `T0` item, entitlement, excerpt, live provider-enablement switch, or account (including unrouted Phase D paths, mid-pipeline before Call 2+, redirected URL/hash identity, and concurrent candidate removal) asserting live denial and zero unauthorized downstream provider calls at every touched boundary, plus a client test confirming hydrated state is wiped immediately on `{ enabled: false }` or refusal.

### `G-02` End-to-end registered proof, not stubbed helpers (`#844`, `#845`, `#820`, `#826`)

- **Rule:** Never mark a feature complete when tests only invoke internal helpers directly or substitute mock inventories. Every new pipeline (`openIndependentApplication -> submitMasteryAttempt -> score`, `promoteDiscoveredSourceToT0 -> verification -> hasEntailmentVerifiedT0Block: true`, Phase D -> Phase E v2 rubric readiness) must pass a real registered end-to-end test with zero bypassed callers.
- **Failure signature:** Helper unit tests are green while real registered Convex functions, HTTP routes, or stage handoffs fail, drop required fields, or never wire the guard in production.
- **Required pre-push proof:** Passing end-to-end test through the real registered entrypoint(s) plus mutation/revert proof showing the test fails when the guard or live wiring is reverted.

### `G-03` Structural isolation over blacklists and regexes (`#847`, `#828`, `#833`, `#856`)

- **Rule:** Never rely on post-hoc string blacklists or regex scrubbing to hide held-out answers, rubrics, or `criterionResults`. Never co-author teaching surfaces and held-out assessment prompts in the same LLM call, always server-issue every surfaced identifier (`srv_surface_*`, `srv_case_*`, `generatorVersion`, etc.) before freezing manifests or verifier inputs, enforce exact server-issued identifiers (`srv_surface_*` / `srv_case_*`) on **historical v2 and rollback projections** too (while leaving legacy v1 projection contracts untouched off-mode), and never require an LLM provider wire schema to compute cryptographic hashes/digests (compute SHA-256 deterministically server-side after canonicalization). Audit every learner-projected field (live, historical, and post-rollback reads) against a strict server-issued allowlist so zero provider-controlled metadata (`generatorVersion`, raw `model`, provider response IDs) can leak on v2 rows, use physical separation of teaching vs. held-out assessment fields, and fail closed before publication.
- **Failure signature:** Learner payloads or serialized DTOs leak held-out fields, rubric text, grading metadata, or provider-controlled strings (`generatorVersion`, raw `model`, provider-supplied `surfaceId`/`caseAlias`) through unprojected fields, historical/rollback v2 reads, alternate serialization paths, or bypassable string filters; or strict provider wire schemas fail realistic LLM outputs by requiring model-computed cryptographic hashes.
- **Required pre-push proof:** Automated test asserting exact allowlisted keys and server-issued `srv_surface_*`/`srv_case_*` IDs on serialized learner/client responses (live and historical/rollback v2 reads with adversarial provider metadata), confirming realistic provider outputs without model-computed digests publish cleanly, and verifying fail-closed rejection before publication or projection if isolation invariants cannot be proved.

### `G-04` Row-level provenance & dual-gate flag-flip / rollback parity (`#845`, `#848`, `#824`, `#825`)

- **Rule:** Enforce capability and lane flags at **both** reservation and dispatch. Gate v2 settlement, authority lookups, and rollback logic strictly on row/web-source provenance stored on the row itself (never global flag state alone, never global table-presence `.take(1)` polls or `WeakMap<ctx.db>` memoization on off-mode / `no pilot` / `folder_only` paths, which break wrapped `ctx.db` proxies and `+0`-range parity), never add extra properties to off-mode return contracts, and never filter or drop valid legacy v1 fields (`generatorVersion`, `providerModel`, etc.) with new regexes under capability-off parity so legacy pre-upgrade rows preserve exact off-mode DB query, write, byte, and receipt parity (`d57f7910` 4-query / 2,080-byte path).
- **Failure signature:** Mid-flight `true -> false` or `false -> true` flag flips either double-dispatch, strand in-flight work, leak extra off-mode return fields, add extra DB reads/writes/bytes on ordinary legacy rows when capabilities are off (including when unrelated shared-authority rows exist), or strip valid historical v1 fields via newly added regexes.
- **Required pre-push proof:** Automated test covering `true -> false` and `false -> true` flag flips across reservation and dispatch, plus off-mode enumerating parity proving legacy pre-upgrade rows hold exact `+0`-range query/write/byte/receipt and v1 field parity even with unrelated shared rows present.

### `G-05` 1-hop blast-radius audit before commit (`#824`, `#825`, `#835`, `#841`)

- **Rule:** For every touched field, table, validator, or route, grep repo-wide for all sibling publication sites, projections, `convex/dataExport.ts`, `convex/accountDeletion.ts`, `convex/learnV2PilotRetirement.ts`, `tests/fixtures/learn-v2-pilot-cost/dev-*.json`, and `convex/learnV2ArtifactLineage.coverage.test.ts`.
- **Failure signature:** One call site or schema table changes while sibling projections, export/deletion/retirement hooks, cost-parity fixtures, or lineage coverage tests drift silently.
- **Required pre-push proof:** Record the repo-wide grep targets inspected and confirm every sibling site, export/deletion/retirement hook, fixture, and coverage test is updated or explicitly unaffected.

### `G-06` Server-confirmed UI state only (`#846`)

- **Rule:** Never let client timers fabricate server lane progress, never render unpersisted or capped candidates the server will not promote, and map distinct backend failure reasons (`budget_exhausted`, `deadline_exceeded`, `waterfall_exhausted`, `provider_unavailable`) truthfully without conflating them.
- **Failure signature:** Progress UI advances on client intervals ahead of server confirmation, displays candidates the server dropped/capped, or collapses distinct backend failure codes into one misleading banner.
- **Required pre-push proof:** Component/integration tests confirming UI state advances only on server responses, capped/unpersisted candidates are never rendered as promotable, and each backend failure reason renders its distinct truthful state.

### `G-07` Built-artifact & SSR prefetch off-mode verification (`#827`, `#841`)

- **Rule:** Never trust static `if (!FLAG)` guards or `defineAsyncComponent` alone in Vue/Nuxt. Verify actual built `dist/_nuxt/` chunks, `precomputed.mjs`, SSR `<link rel="prefetch">`, and `pilot-ordinary-registrations` have zero off-mode bloat or leakage.
- **Failure signature:** Feature chunks, CSS, route preloads, or ordinary registrations still leak into the built bundle or SSR HTML when flags are `false`.
- **Required pre-push proof:** Built-artifact diff against base with capability flags `false` verifying `dist/_nuxt/` chunks, `precomputed.mjs`, SSR `<link rel="prefetch">` output, and `pilot-ordinary-registrations` show zero off-mode leakage or bloat.

### `G-08` Framework & schema traps (`#827`, `#825`, `#844`)

- **Rule:** Watch Vue optional `boolean` props coercing `undefined -> false`, preserve additive-only schema indexes (`assertAdditiveSchema`), construct abort errors as `new DOMException('Aborted', 'AbortError')` (so `error.name === 'AbortError'`, never single-argument `DOMException('AbortError')` which produces `name === 'Error'` and misclassifies timeouts as unavailable), guard async UI/session controllers with monotonic generation tokens from commit 1 (checked before state writes, after `nextTick`, and in `finally`), enforce monotonic server-side checkpoint guards on async provider receipt mutations (idempotent exact replay without checkpoint regression, reject conflicting late receipts), preserve focus across async state swaps, and always run `pnpm typecheck:convex` before pushing.
- **Failure signature:** Omitted optional boolean props flip semantics to `false`, schema changes drop/rename indexes, cancelled fetches throw wrong error shapes (e.g. `DOMException` with `name === 'Error'` misclassifying timeouts as unavailable), stale async completions or late provider receipts overwrite newer state or rewind job checkpoints, async swaps drop keyboard focus, or Convex-only TypeScript errors slip past root `pnpm typecheck`.
- **Required pre-push proof:** Targeted tests covering omitted optional boolean props, `assertAdditiveSchema`, `new DOMException('Aborted', 'AbortError')` cancellation explicitly asserting `error.name === 'AbortError'`, stale-epoch rejection via monotonic generation tokens, monotonic server-side checkpoint guards on provider receipt mutations, focus retention across async swaps, and `pnpm typecheck:convex` exit 0.

## Pre-push guardrail self-audit template

Paste and complete in every PR description or round handoff before invoking Astra 6.3 review (see also [review brief template](review-brief-template.md)):

```markdown
### Guardrail Self-Audit (`G-01`..`G-08`)

| ID | Status | Proof or `N/A` reason |
| --- | --- | --- |
| G-01 | PASS / N/A | <live tombstone/suppression boundary & client wipe proof, or why N/A> |
| G-02 | PASS / N/A | <registered E2E test + mutation/revert proof, or why N/A> |
| G-03 | PASS / N/A | <allowlist/structural isolation assertion, or why N/A> |
| G-04 | PASS / N/A | <dual-gate flag-flip & row-provenance off-mode parity proof, or why N/A> |
| G-05 | PASS / N/A | <1-hop grep targets & sibling/export/deletion/retirement/fixture check> |
| G-06 | PASS / N/A | <server-confirmed UI state & failure-reason mapping test, or why N/A> |
| G-07 | PASS / N/A | <built dist/_nuxt, precomputed.mjs, SSR prefetch & registrations check, or why N/A> |
| G-08 | PASS / N/A | <Vue boolean prop, additive schema, `new DOMException('Aborted', 'AbortError')` (`error.name === 'AbortError'`), gen-token & focus proof, or why N/A> |
```
