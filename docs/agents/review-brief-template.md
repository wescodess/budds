# Review brief template

Use for Astra 6.3 (`codex` / `gpt-6.3-astra`) Stage A (parallel Lens A + Lens B, risk-rotated gate lenses, or single-lens delta) and fresh independent cross-family Stage B reviews against Gemini 4 Neon-authored changes. Effort precedence follows [review-gate](../../.agents/skills/review-gate/SKILL.md#routing-and-preparation): `"ultra"` for all code/runtime Round 1 full audits and high-risk security, authority, privacy, schema, `#642`, or `#817` gates; `"high"` or `"xhigh"` for lower-risk narrow delta re-checks and follow-up verification; pure documentation/policy-only PRs (zero runtime, schema, or config changes) may run Stage A and Stage B at `"high"` effort. Replace the angle-bracket fields before dispatch. Describe product behaviour plainly, including the action, state or result the reviewer must verify.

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

Split **Lens A** and **Lens B** across parallel reviewers (`a` + `b`) in Round 1 dual-lens Stage A (with Lens B carrying the mandatory Round 1b operational-wiring checks from [review-gate](../../.agents/skills/review-gate/SKILL.md#review-mechanics-for-all-work)). On later full rounds, pair a risk-rotated gate lens from [Stage A](../../.agents/skills/review-gate/SKILL.md#stage-a-astra-63-loop) with the latest fix delta. Run both lenses scoped to the diff in single-reviewer passes (Stage B, sequential Round 1, or narrow delta). Applicable to fresh independent Stage A and Stage B reviewers (`codex` / `gpt-6.3-astra`, paired with an approved non-Codex family whenever an owner-authorized Codex run authored or fixed code on the PR).

### Lens A — Adversarial runtime, state-machine & framework trap hunter

1. **Adversarial runtime probes (`>= 2` when touching runtime/stateful code; skip with explicit note on docs-only, test-only, or non-runtime PRs):** Run at least two throwaway adversarial runtime probes (inline `node`/`vitest` or read-only scripts in `/tmp`, leaving `git status --porcelain` empty) targeting untested state transitions. Verify behaviour directly rather than relying solely on the PR author's tests.
2. **Transitions, boundaries & concurrency (when applicable; skip with explicit note on docs-only or static-only PRs):** Trace rolling-deploy and mid-flight capability flag flips (`true -> false` and `false -> true`), exact boundary equality (`===`), `0 / 1 / 2+` cardinality, partial failures, abort/timeout cleanup, and duplicate or out-of-order settlement.
3. **Framework traps (when applicable; skip with explicit note on docs-only or non-Vue/non-Convex PRs):** Scan for Vue optional `boolean` prop default-to-`false` coercions, reactive prop vs snapshot staleness, focus loss or steal on async state swaps, Convex validator vs schema/index parity, and error-body truncation that must preserve HTTP status classification.

### Lens B — Operational wiring, 1-hop blast radius, built-artifact off-parity & contract auditor

4. **Mandatory operational-wiring & post-merge `dev` impact (required in Round 1b, or Round 1 when sequential):** Verify every new or modified validator, guard, route, ledger, script, or policy is wired into its real production, CI, or agent entrypoint (not exercised only by fixture tests), works on ordinary repo PRs and fresh checkouts without `.nuxt/` (when applicable; skip with explicit note if N/A), and causes no unexpected post-merge `dev` impact.
5. **1-hop blast-radius grep:** Grep repo-wide for every touched field, table, validator, route, component, doc anchor, or policy rule across callers, projections, serializers, sibling publication sites, export collections, account-deletion and pilot-retirement hooks, and — **when applicable (skip with explicit note on docs-only, test-only, or non-Learn PRs)** — `tests/fixtures/learn-v2-pilot-cost/dev-*.json` and `convex/learnV2ArtifactLineage.coverage.test.ts`.
6. **Built-artifact & off-mode differential check (when applicable to UI, route, SSR, or capability PRs; skip with explicit note on docs-only, test-only, or non-Learn/non-UI PRs):** Verify real runtime output rather than trusting static `if (!FLAG)` or `defineAsyncComponent` alone. Inspect the built bundle, SSR manifest, route chunk and CSS, prefetch links, rendered DOM, and DB read-count delta against `<base SHA>` with capability flags set to `false`.
7. **Line-by-line contract verification:** Check every diff hunk against the ticket/spec, linked policies/docs, and — **when applicable (skip with explicit note on docs-only, test-only, or non-Learn PRs)** — `#642` five conditions, `#482`, `ADR-0009` / `ADR-0011` / `ADR-0014`, and Learn Standards `#1` / `#2` / `#12` / `#20`.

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
