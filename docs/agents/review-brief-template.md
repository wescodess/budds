# Review brief template

Use for Astra 6.2 Stage A (parallel Lens A + Lens B or single-lens delta) and Gemini 4 Neon reviews. Replace the angle-bracket fields before dispatch. Describe product behaviour plainly, including the action, state or result the reviewer must verify.

## Setup

- PR and ticket or spec: `<PR URL>` and `<ticket or spec>`
- Fetch `<PR head ref>` from `<remote>` and verify it resolves to `<head SHA>`. Review that SHA. Report any mismatch before reviewing.
- Use `<base SHA>` as the diff base. Read `git diff <base SHA> <head SHA>`.
- Review focus: `<Lens A | Lens B | both lenses (Stage B / single-lens) | delta re-check + prior findings>`. Dismissed findings and reasons: `<ledger link or none>`.

## Read

- `<ticket or spec, changed files, and affected entry points>`
- `<applicable design decision records, standards, and threat model>`
- [Review gate](../../.agents/skills/review-gate/SKILL.md) and, for Learn, the [numbered Learn standards](learn-standards.md).

## Review bar and signal triage

- Review for `<dark-merge or full>` bar. Activation issue: `<issue URL if the owner designated one>`.
- **Signal over noise:** Hunt **P0/P1 ship-stoppers** and **material P2 defects**: security, privacy, or Learn Standard `#20` leaks; data or budget-ledger corruption; broken live wiring; off-mode `dev` parity, bundle, or read-count regressions; non-additive schema changes; and real learner-facing UI or a11y breakages. Do not churn on P3 nits, JSDoc/comment tweaks, style preferences, hypothetical multi-fault races, or low-impact edge cases.
- **Tier 1 — Current PR / active bar (target 1–2 fix rounds max):**
  - Only P0/P1 ship-stoppers and material P2 contract/runtime breaks block merge.
  - Under an activation issue, mark a finding **merge-blocking** if it breaches any of the [five merge conditions](../../.agents/skills/review-gate/SKILL.md#bar-for-merging-to-dev) and **activation-blocking** if it is a material enabled-behaviour defect that must close before enablement. For dark-merge PRs, `0` confirmed P0/P1 + off-mode `dev` parity intact + green required checks = merge; do not spin extra fix or re-review rounds for non-merge-blocking low-impact P2/P3 items.
  - Activation uses the full Stage A bar on the integrated activation commit; review enabled behaviour as well.
- **Tier 2 — Next-round prioritized backlog (nothing dropped silently):**
  - Do not fix real, low-impact **P2-low / P3** defects mid-PR and do not attach them as native activation blockers. Group them in the `Next-round backlog` return section by domain/surface (severity, `file:line`, repro, and target round such as next milestone or hardening round) for clean follow-up filing and verification.
- Cite the written rule for each finding, including its number for Learn. Send any proposed new rule as a spec question. A concrete defect in behaviour that reaches learners or staff still blocks under the applicable bar.
- Severity scale: **P0** (critical), **P1** (high), **P2** (material medium vs `P2-low`), **P3** (low).

## Tuned high-impact review checks

Split **Lens A** and **Lens B** across parallel reviewers (`a` + `b`) in dual-lens Stage A. Run both lenses scoped to the diff in single-reviewer passes (Stage B or narrow delta). Applicable to both Astra 6.2 and Gemini 4 Neon reviewers.

### Lens A — Adversarial runtime, state-machine & framework trap hunter

1. **Adversarial runtime probes (`>= 2` required):** Run at least two throwaway adversarial runtime probes (inline `node`/`vitest` or read-only scripts in `/tmp`, leaving `git status --porcelain` empty) targeting untested state transitions. Verify behaviour directly rather than relying solely on the PR author's tests.
2. **Transitions, boundaries & concurrency:** Trace rolling-deploy and mid-flight capability flag flips (`true -> false` and `false -> true`), exact boundary equality (`===`), `0 / 1 / 2+` cardinality, partial failures, abort/timeout cleanup, and duplicate or out-of-order settlement.
3. **Framework traps:** Scan for Vue optional `boolean` prop default-to-`false` coercions, reactive prop vs snapshot staleness, focus loss or steal on async state swaps, Convex validator vs schema/index parity, and error-body truncation that must preserve HTTP status classification.

### Lens B — 1-hop blast radius, built-artifact off-parity & contract auditor

4. **1-hop blast-radius grep:** Grep repo-wide for every touched field, table, validator, route, or component across callers, projections, serializers, sibling publication sites, export collections, account-deletion and pilot-retirement hooks, `tests/fixtures/learn-v2-pilot-cost/dev-*.json`, and `convex/learnV2ArtifactLineage.coverage.test.ts`.
5. **Built-artifact & off-mode differential check (UI, route, SSR, or capability PRs):** Verify real runtime output rather than trusting static `if (!FLAG)` or `defineAsyncComponent` alone. Inspect the built bundle, SSR manifest, route chunk and CSS, prefetch links, rendered DOM, and DB read-count delta against `<base SHA>` with capability flags set to `false`.
6. **Line-by-line contract verification:** Check every diff hunk against the ticket/spec, ADRs, and Learn standards (`#642` five conditions, `#482`, `ADR-0009` / `ADR-0011` / `ADR-0014`, and Learn Standards `#1` / `#2` / `#12` / `#20`).

## Checks

Run only `<targeted tests and probes>` plus the required Lens A runtime probes and Lens B artifact/parity checks. CI runs the full suite. Report which checks ran and which were unrun. Confirm `git status --porcelain` is empty before returning. Stop only processes you started, by PID; pattern-based kills are prohibited.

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
