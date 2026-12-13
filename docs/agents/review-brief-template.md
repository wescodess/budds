# Review brief template

Use for Hybrid Stage A pairs (`1× codex / gpt-6.3-astra` + `1× Tuned codex / gpt-6.2-sol` across parallel Lens A + Lens B or risk-rotated gate lenses), narrow delta re-checks (`Tuned codex / gpt-6.2-sol`), and mandatory fresh independent cross-family Stage B reviews (`codex / gpt-6.3-astra`) against Gemini 4 Neon-authored changes. Effort and routing follow [review-gate](../../.agents/skills/review-gate/SKILL.md#routing-and-preparation): `"ultra"` for code/runtime Round 1 full audits and high-risk security, authority, privacy, schema, `#642`, or `#817` gates; `"high"` for lower-risk narrow delta re-checks (`"ultra"` if touching high-risk `#642`, `#817`, security, authority, privacy, or schema); pure documentation/policy-only PRs (zero runtime, schema, or config changes) may run Stage A and Stage B at `"high"` effort. Every Tuned `gpt-6.2-sol` brief **must** include the [5-tweak Daybreak-safe review protocol](#tuned-sol-62-gpt-62-sol-5-tweak-daybreak-safe-review-protocol) below and fall back immediately to `codex / gpt-6.3-astra` if Daybreak ever triggers. Replace the angle-bracket fields before dispatch. Describe product behaviour plainly, including the action, state or result the reviewer must verify.

## Setup

- PR and ticket or spec: `<PR URL>` and `<ticket or spec>`
- Fetch `<PR head ref>` from `<remote>` and verify it resolves to `<head SHA>`. Review that SHA. Report any mismatch before reviewing.
- Use `<base SHA>` as the diff base. Read `git diff <base SHA> <head SHA>`.
- Review focus: `<Lens A | Lens B | risk-rotated gate lens (e.g. UI fidelity to docs/design/<slug>/, server authority/security, or tests proving behaviour) | both lenses (Stage B / single-lens) | delta re-check + prior findings>`. Dismissed findings and reasons: `<ledger link or none>`.

## Read

- `<ticket or spec, changed files, and affected entry points>`
- `<applicable design decision records, standards, and threat model>`
- [Review gate](../../.agents/skills/review-gate/SKILL.md), [Neon dev guardrails](neon-dev-guardrails.md) (verify the author's `G-01`..`G-08` self-audit claims against the diff), and, for Learn, the [numbered Learn standards](learn-standards.md).

## Review bar and signal triage

- Review for `<dark-merge or full>` bar. Activation issue: `<issue URL if the owner designated one>`.
- **Signal over noise:** Hunt **P0/P1 ship-stoppers** and **material P2 defects**: security, privacy, or Learn Standard `#20` leaks; data or budget-ledger corruption; broken live wiring; off-mode `dev` parity, bundle, or read-count regressions; non-additive schema changes; and real learner-facing UI or a11y breakages. Do not churn on P3 nits, JSDoc/comment tweaks, style preferences, hypothetical multi-fault races, or low-impact edge cases.
- **Tier 1 — Current PR / active bar (target 1–2 fix rounds max):**
  - Only `P0`/`P1` ship-stoppers and material `P2` defects block merge (under the full bar), trigger tiered delta re-check failures, and count toward the three-round stop rule.
  - Under an activation issue (e.g. `#642`), mark a Tier 1 finding **merge-blocking** if it breaches any of the [five merge conditions](../../.agents/skills/review-gate/SKILL.md#bar-for-merging-to-dev) and **activation-blocking** if it is a material enabled-behaviour defect gated behind default-off flags that must close before enablement. Report activation blockers even when the round is clean for merge. Once all five `#642` merge conditions hold (`0` confirmed `P0`/`P1`, off-mode `dev` parity intact, flag-independent learner/grant isolation, off-mode write parity with additive-only schema, and green required checks), required Stage A/B rounds pass at the final head, and confirmed material activation blockers are filed as native blockers of the effort activation issue (e.g. `#642`), the PR is ready to merge — do not spin extra fix or re-review rounds for non-merge-blocking `P2-low`/`P3` items.
  - Activation uses the full Stage A bar on the integrated activation commit; review enabled behaviour as well.
- **Tier 2 — Next-round prioritized backlog (non-blocking, nothing dropped silently):**
  - Real, low-impact **`P2-low` / `P3`** defects do not block merge (full or dark-merge), do not fail tiered delta re-checks, do not count toward the three-round stop rule or trigger extra mid-PR fix rounds, and are not attached as native blockers of the effort activation issue. Group them in the `Next-round backlog` return section by domain/surface (severity, `file:line`, repro, and target round such as next milestone or hardening round) so the orchestrator can consolidate them into grouped, prioritized follow-up backlog issue(s).
- Cite the written rule for each finding, including its number for Learn. Send any proposed new rule as a spec question. A concrete defect in behaviour that reaches learners or staff still blocks under the applicable bar.
- Severity scale: **P0** (critical), **P1** (high), **P2** (material medium vs `P2-low`), **P3** (low).

## Tuned high-impact review checks

Split **Lens A** and **Lens B** across parallel reviewers (`a` + `b`: default Hybrid Stage A pair of `1× codex / gpt-6.3-astra` + `1× Tuned codex / gpt-6.2-sol` with immediate `gpt-6.3-astra` fallback on any Daybreak abort) in Round 1 dual-lens Stage A (with Lens B carrying the mandatory Round 1b operational-wiring checks from [review-gate](../../.agents/skills/review-gate/SKILL.md#review-mechanics-for-all-work)). On later full rounds, pair a risk-rotated gate lens from [Stage A](../../.agents/skills/review-gate/SKILL.md#stage-a-hybrid-review-loop) with the latest fix delta. Run both lenses scoped to the diff in single-reviewer passes (mandatory `codex / gpt-6.3-astra` Stage B, sequential Round 1, or Tuned `codex / gpt-6.2-sol` narrow delta re-check). Applicable to fresh independent Stage A (`gpt-6.3-astra` + Tuned `gpt-6.2-sol`) and mandatory Stage B (`codex / gpt-6.3-astra`) reviewers, paired with an approved non-Codex family whenever an owner-authorized Codex run authored or fixed code on the PR.

### Lens A — Adversarial runtime, state-machine & framework trap hunter

1. **Adversarial runtime probes (`>= 2` when touching runtime/stateful code; skip with explicit note on docs-only, test-only, or non-runtime PRs):** Run at least two throwaway adversarial runtime probes (inline `node`/`vitest` or read-only scripts in `/tmp`, leaving `git status --porcelain` empty) targeting untested state transitions. Verify behaviour directly rather than relying solely on the PR author's tests.
2. **Transitions, boundaries & concurrency (when applicable; skip with explicit note on docs-only or static-only PRs):** Trace rolling-deploy and mid-flight capability flag flips (`true -> false` and `false -> true`), exact boundary equality (`===`), `0 / 1 / 2+` cardinality, partial failures, abort/timeout cleanup, and duplicate or out-of-order settlement.
3. **Framework traps (when applicable; skip with explicit note on docs-only or non-Vue/non-Convex PRs):** Scan for Vue optional `boolean` prop default-to-`false` coercions, reactive prop vs snapshot staleness, focus loss or steal on async state swaps, Convex validator vs schema/index parity, and error-body truncation that must preserve HTTP status classification.

### Lens B — Operational wiring, 1-hop blast radius, built-artifact off-parity & contract auditor

4. **Mandatory operational-wiring & post-merge `dev` impact (required in Round 1b, or Round 1 when sequential):** Verify every new or modified validator, guard, route, ledger, script, or policy is wired into its real production, CI, or agent entrypoint (not exercised only by fixture tests), works on ordinary repo PRs and fresh checkouts without `.nuxt/` (when applicable; skip with explicit note if N/A), and causes no unexpected post-merge `dev` impact.
5. **1-hop blast-radius grep:** Grep repo-wide for every touched field, table, validator, route, component, doc anchor, or policy rule across callers, projections, serializers, sibling publication sites, export collections, account-deletion and pilot-retirement hooks, and — **when applicable (skip with explicit note on docs-only, test-only, or non-Learn PRs)** — `tests/fixtures/learn-v2-pilot-cost/dev-*.json` and `convex/learnV2ArtifactLineage.coverage.test.ts`.
6. **Built-artifact & off-mode differential check (when applicable to UI, route, SSR, or capability PRs; skip with explicit note on docs-only, test-only, or non-Learn/non-UI PRs):** Verify real runtime output rather than trusting static `if (!FLAG)` or `defineAsyncComponent` alone. Inspect the built bundle, SSR manifest, route chunk and CSS, prefetch links, rendered DOM, and DB read-count delta against `<base SHA>` with capability flags set to `false`.
7. **Line-by-line contract verification:** Check every diff hunk against the ticket/spec, linked policies/docs, and — **when applicable (skip with explicit note on docs-only, test-only, or non-Learn PRs)** — `#642` five conditions, `#482`, `ADR-0009` / `ADR-0011` / `ADR-0014`, and Learn Standards `#1` / `#2` / `#12` / `#20`.

## Tuned Sol 6.2 (`gpt-6.2-sol`) 5-Tweak Daybreak-Safe Review Protocol

Include all five requirements below verbatim whenever dispatching `codex` / `gpt-6.2-sol` in a Hybrid Stage A pair or narrow delta re-check (backed by the [2026-12-12 Sol 6.2 vs. Astra 6.3 benchmark](../research/review-gate-sol62-vs-astra63-2026-12-12.md)). If a Daybreak filter abort ever occurs, do not retry `gpt-6.2-sol` — fall back immediately to `codex / gpt-6.3-astra` and record the fallback in the review ledger.

1. **Zero-Edit `/tmp` Vite-Plugin Runtime Probe Recipe (skip with explicit N/A note on pure docs/policy-only PRs):**
   Never edit tracked repository files to run runtime or mutation probes. Create a unique temp directory per concurrent reviewer (`/tmp/probe-<slot>`, e.g., `/tmp/probe-r1b`), verify `git status --porcelain` is empty at start and end, and remove `/tmp/probe-<slot>` before returning:

   ```js
   // /tmp/probe-<slot>/probe.config.mjs
   import base from '<REPO_ROOT>/vitest.config.ts'
   export default {
     ...base,
     root: process.cwd(),
     plugins: [...(base.plugins ?? []), {
       name: 'probe-inject',
       enforce: 'pre',
       transform(code, id) {
         if (!id.endsWith('<TARGET_REL_PATH>')) return null
         const next = code.replace('<BEFORE>', '<AFTER>')
         if (next === code) throw new Error('probe-inject: target pattern not matched')
         return { code: next, map: null }
       },
     }],
   }
   ```

   Run each targeted probe with:

   ```bash
   node_modules/.bin/vitest run --config /tmp/probe-<slot>/probe.config.mjs --no-cache --no-file-parallelism --maxWorkers=1 -t '<TAG>'
   ```

   Remove `/tmp/probe-<slot>` (`rm -rf /tmp/probe-<slot>`) and confirm `git status --porcelain` is empty before exit.

2. **Paired `(control, variant)` Differential Probing (skip with explicit N/A note on pure docs/policy-only PRs):**
   Run `>= 2` paired positive/negative runtime probes — comparing an unmodified `(control)` run against each injected `(variant)` run — plus base-vs-head off-mode read/write/byte parity checks when touching capability-gated paths.

3. **Output-Surface Field-Origin Audit:**
   Enumerate every field serialized to learner/client projections or persisted records touched by the diff and classify each field's origin as **`server-issued`**, **`provider-returned`**, or **`cached-snapshot`**. Flag any contract divergence or unintended field visibility where provider-returned or stale cached-snapshot data crosses an authoritative boundary or learner projection.

4. **1-Hop Blast-Radius Grep + Built-Artifact Check:**
   Grep repo-wide for sibling callers, projections, `convex/dataExport.ts`, `convex/accountDeletion.ts`, `convex/learnV2PilotRetirement.ts`, `convex/learnV2Retention.ts`, `tests/fixtures/learn-v2-pilot-cost/dev-*.json`, `convex/learnV2ArtifactLineage.coverage.test.ts`, and `tests/capability-off-parity/sentinels.test.ts` (explicitly noting N/A on pure docs/policy-only or non-Learn PRs), plus `dist/_nuxt/` and SSR `<link rel="prefetch">` output whenever UI or routes are touched.

5. **Strict Neutral Product-Correctness Vocabulary (Brief & Reviewer Findings):**
   Frame both the review brief and every finding strictly in neutral product-correctness terms: use **"invariant mismatch"**, **"unexpected fallback"**, **"unintended field visibility"**, **"boundary check"**, **"contract divergence"**, and **"state transition defect"**. Avoid security-trigger wording that causes false-positive filter aborts (when adapting the template above for Tuned `gpt-6.2-sol`, replace labels like "Adversarial runtime" or "server authority/security" with neutral labels like "Runtime state-transition probes" or "boundary and contract checks"). If a filter abort ever occurs anyway, fall back immediately to `codex / gpt-6.3-astra`.

### Copy-paste addendum for Tuned Sol 6.2 (`gpt-6.2-sol`) briefs

```markdown
## Tuned Sol 6.2 execution protocol (mandatory)
- **Zero-edit `/tmp` Vite-plugin probes (skip with N/A note if docs/policy-only):** Put throwaway probe configs in a unique `/tmp/probe-<slot>/probe.config.mjs` (Vite `transform` plugin wrapping `<REPO_ROOT>/vitest.config.ts`) and run `node_modules/.bin/vitest run --config /tmp/probe-<slot>/probe.config.mjs --no-cache --no-file-parallelism --maxWorkers=1 -t '<TAG>'`. Never edit repo files; remove `/tmp/probe-<slot>` before exit and confirm `git status --porcelain` is empty at start and end.
- **Paired `(control, variant)` differential probing (skip with N/A note if docs/policy-only):** Run `>= 2` paired positive/negative runtime probes plus base-vs-head off-mode read/write/byte parity where applicable.
- **Output-surface field-origin audit:** Enumerate every serialized learner/client projection field and persisted record field touched by the diff and classify each as `server-issued` vs `provider-returned` vs `cached-snapshot`.
- **1-hop blast-radius grep + built-artifact check:** Inspect sibling callers, projections, `convex/dataExport.ts`, `convex/accountDeletion.ts`, `convex/learnV2PilotRetirement.ts`, `convex/learnV2Retention.ts`, `tests/fixtures/learn-v2-pilot-cost/dev-*.json`, `convex/learnV2ArtifactLineage.coverage.test.ts`, `tests/capability-off-parity/sentinels.test.ts` (mark N/A if non-Learn/docs-only), and `dist/_nuxt/` / SSR prefetch if UI touched.
- **Neutral product-correctness vocabulary:** State all findings using neutral product-correctness terms (`invariant mismatch`, `unexpected fallback`, `unintended field visibility`, `boundary check`, `contract divergence`, `state transition defect`); avoid security-trigger phrasing.
```

## Checks

Run only `<targeted tests and probes>` plus the applicable Lens A runtime probes and Lens B operational-wiring / artifact-parity checks (explicitly noting any N/A checks on docs-only, test-only, or non-Learn PRs). CI runs the full suite. Report which checks ran and which were unrun or N/A. Confirm `git status --porcelain` is empty before returning. Stop only processes you started, by PID; pattern-based kills are prohibited.

## Return

Start with the verdict required by the [review mechanics](../../.agents/skills/review-gate/SKILL.md#review-mechanics-for-all-work).

### Blocking and material findings (`P0`, `P1`, material `P2`)

Report each confirmed ship-stopper or material defect using this format:

```text
<P0/P1/P2> | <file:line> | <merge-blocking or activation-blocking, if applicable>
Repro: <concrete steps or input and observed behaviour>
Expected: <required behaviour>
Rule broken: <document and section or rule number, or concrete learner or staff defect>
Evidence and confidence: <observations and confidence>
Suggested fix: <smallest change that restores the required behaviour>
```

### Next-round backlog (optional, real low-impact `P2-low` / `P3` only)

Group real, non-blocking low-impact defects by domain/surface so the orchestrator can file prioritized follow-up issues without stalling this PR. Omit style preferences, JSDoc/comment tweaks, P3 nits, and hypothetical multi-fault races.

```text
<P2-low/P3> | <domain/surface> | <file:line> | Target: <next milestone / hardening round>
Repro: <brief concrete trigger and observed impact>
```

Follow with targeted check and probe results, unrun checks, and any spec questions.
