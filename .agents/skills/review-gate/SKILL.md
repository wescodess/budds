---
name: review-gate
description: Run before an implementation PR is ready or merged. Require independent Astra 6.2 Stage A reviews to high confidence, then cross-family Stage B sign-off (Gemini 4 Neon, or Opus 5.5 when available), with verified fixes and a ledger tied to the final head.
---

# Review gate

The orchestrator runs this gate on a committed merge unit or PR, verifies findings, and dispatches fixers. Reviewers are read-only; fixers never review their own fix. An agent that cannot delegate must hand back to the orchestrator.

## Routing and preparation

Use a new `delegate_task` with fresh context for every review and re-check; never resume a previous reviewer. Call `orchestrator_capabilities` once before the first delegation. If a required model is unavailable for any reason other than Gemini 4 Neon quota exhaustion, report the blocker instead of substituting.

- **Stage A reviewer (primary deep review & remediation loops):** Astra 6.2 (`codex`, model `gpt-6.2-astra`). Effort precedence: `"ultra"` takes precedence for Round 1 full audits and any Stage A round covering high-risk `#642`, security, or schema changes; `"high"` applies to lower-risk iterative fix checks and narrow lower-risk delta re-checks.
- **Stage B reviewer (independent cross-family final sign-off):** Gemini 4 Neon (`antigravity`, model `gemini-4-neon`, `target.options.thought_level: "high"` standard; `"xhigh"` on release-blocking, UI-a11y, or schema gates), returning Stage B to Opus 5.5 (`claudeAgent`, model `claude-opus-5-5`, `target.options.effort` chosen for risk) once Claude billing is active.
- **Fixers:** Non-UI fixes run on Gemini 4 Neon (`antigravity`, `gemini-4-neon`, thought level chosen for complexity). UI fixes at either stage follow [ui-design-gate](../ui-design-gate/SKILL.md#model-routing) (Opus 5.5 `claudeAgent`/`claude-opus-5-5` by default, or an explicit current-directive owner override permitted for UI implementation or UI fixes).
- **Retired / manual fallback reviewers:** `gpt-6.1-sol` is retired (dominated in the [2026-12-09 4-way benchmark](../../../docs/research/review-gate-4way-benchmark-2026-12-09.md)). Keep `gpt-6.2-sol` (`codex`) strictly as a manual fallback if `gpt-6.2-astra` is rate-limited (never primary automated Stage A due to OpenAI Daybreak filter aborts on security/privacy reviews).
- **Concurrency pacing and quota fallback:** Keep at most `5` active Gemini 4 Neon runs across all hosts (`<= 3` on the primary host, plus up to `2` light/review tasks or `1` RAM-heavy task such as `vue-tsc`, `nuxt build`, `pnpm install`, or `gate.mjs check` on a secondary 8 GB host). For **Neon quota exhaustion only**, step down the owner-approved 3-tier ladder — `antigravity` / `gemini-4-neon` -> `antigravity` / `claude-opus-5-5` (`target.options.thought_level: high`) -> `claudeAgent` / `claude-opus-5-5` (`target.options.effort: high`) — and return to Neon once quota resets. Record every fallback run in the ledger. Never allow a fixer model family to hold sole uncorroborated sign-off on its own Stage B fix; whenever the Stage B reviewer shares a model family with the actual fixer or on Stage B step 3, require a fresh cross-family re-check from an approved model family independent of the actual fixer (`codex` / `gpt-6.2-astra` at `high` by default for Neon or Opus fixes; another approved independent family if the fixer ran on Codex; stop and escalate to the human dev if no independent family is available).

UI fixes at either stage follow [ui-design-gate](../ui-design-gate/SKILL.md#model-routing) (Opus 5.5 by default, or an explicit current-directive owner override permitted for UI implementation or UI fixes). Reviewers stay as specified below; only fixers change. UI fixers read the approved inputs in `docs/design/<slug>/`; material design changes return through that gate.

Pin the comparison base and current head SHA. Give each reviewer the ticket or spec, the diff to that head, relevant standards and design records, an explicit threat model (for example, honest repo code versus adversarial untrusted input, so reviewers target real defects instead of contrived obfuscation), their lens, and already-dismissed findings with reasons. Review the pinned snapshot; discard a round if its head changes while it runs.

Require each finding to include **file and line, severity, concrete failure scenario, evidence, and confidence**. Style preferences are not findings. The orchestrator checks each claim against the spec and code before acting, records dismissals with reasons, and dispatches confirmed findings for fixes. Commit fixes before the next round.

## Pre-push proof gate

Before pushing an initial PR into Stage A and before pushing fix commits between rounds, the implementer verifies and records a proof summary in the PR description or round handoff:

- **Mutation/revert proof:** For every new guard or bug fix, temporarily break or revert the guard/fix and confirm the test fails, then restore it and confirm the test passes, proving tests are not vacuous.
- **Live wiring proof:** Confirm every new validator, ledger, or guard is wired into its real production or CI entrypoint, not exercised only by fixture tests.
- **Monotonic generation tokens:** For stateful async UI or session controllers, add a monotonic generation token from commit 1 and check it before state writes, after `nextTick`, and in `finally`.
- **Real-repo smoke checks:** For shared tooling or infrastructure PRs, run live-repo smoke checks against the live inventory, a fresh checkout without `.nuxt/`, and an ordinary doc edit such as `CONTEXT.md`.

## Dark merge and activation

Use the dark-merge tier only for default-off work in an effort the owner has placed under an activation issue. The current effort is Learn measurement, Phase C and then Phase D as it lands, under [#642](https://github.com/wescodess/budds/issues/642). Pin the activation issue before review. Other efforts use the full gate.

### Bar for merging to `dev`

All five conditions from [the Learn measurement activation gate (#642)](https://github.com/wescodess/budds/issues/642) must hold:

1. There are no confirmed P0 or P1 findings.
2. With the capabilities off, every registered function and HTTP route preserves `dev` behaviour and cost. Document reads and index ranges match, with an allowance for one extra compact range. An enumerating parity test checks this.
3. Regardless of flag state, learners and users without a live grant cannot see report data, another learner's data, answer keys or measurement items.
4. With the capabilities off, writes match `dev`. Schema changes are additive.
5. All required checks pass.

Classify every finding as **merge-blocking** if it breaches this bar or **activation-blocking** otherwise. For a dark merge, Stage A requires two fresh rounds at the same head with no merge-blocking findings and passing required checks (or an eligible single focused delta re-check under the tiered delta rule below, which never bypasses two clean Stage A rounds). Any new commit resets the count. Run the existing Stage B procedure scoped to the merge bar. Before merging, file each confirmed activation-blocking finding as a GitHub issue and register it as a native blocker of the effort's activation issue.

### Before enabling a capability

Close every issue that blocks activation, satisfy the existing activation holds, and pass the full gate on the integrated feature at the activation commit. Run Stage A to two clean rounds under the full Stage A bar, then Stage B on the full change. For Learn measurement, the holds include reviewing the documented viewer residuals before granting report access outside the core team. Enabling flags in production remains a human owner decision.

Record the activation ledger on the activation issue. Enable the gated activation commit or a candidate whose complete tree delta has been confirmed behaviour-preserving. For a candidate, require a fresh Stage A (`codex` / `gpt-6.2-astra`) re-check of `git diff <gated-activation-sha> <candidate-sha>`, including changes inherited from any new base, using the Stage A effort rule (`high` for narrow, lower-risk deltas; `ultra` when the comparison includes high-risk `#642`, security, or schema changes). Use `git range-diff` as supporting evidence for the patch series. Require passing checks at the candidate and record the re-check and checks in the activation ledger. If the complete delta cannot be confirmed behaviour-preserving, run the full gate at the new activation commit.

## Review mechanics for all work

- Keep each PR to one ticket and about 1,000 changed lines outside tests. Split larger changes into separate tickets and PRs.
- Run full parallel Stage A (`a` + `b`: two fresh, independent reviewers at the same head) for Round 1 and any round changing non-trivial production logic. Give Round 1b (or Round 1 when sequential) an **operational and wiring lens** checking real entrypoint wiring, ordinary repo PRs / fresh checkouts, and post-merge `dev` impact. On later full rounds, rotate one reviewer's lens by risk and have the other cover the latest fix delta. Each review counts as one round toward the clean-round requirement, the eight-round budget, and the three-round convergence window; a clean pair meets the two-round requirement. Combine the pair's confirmed findings into one fixer brief and push once after the combined fix (and push once after fixes from a sequential review).
- **Tiered delta re-checks:** Run a **single focused delta re-check** (one fresh reviewer on the narrow delta) before moving to Stage B **only** when a follow-up fix touches only tests, only docs, or `<= 30` changed non-test lines of narrowly scoped logic AND either (a) the PR already met the clean Stage A bar once at an earlier head (two clean rounds or a clean pair) or (b) the rest of the PR already passed two clean Stage A rounds. Fixes to medium-or-higher findings in server authority, security, or privacy are excluded and always require full parallel Stage A. A tiered delta re-check counts as one round toward the eight-round budget and the three-round convergence window, and requires passing checks at that head; if it confirms any medium-or-higher finding (merge-blocking for dark merge), fix it and return to full parallel Stage A.
- Surface copy, token, and policy deviations during Round 1 rather than after Stage B so owner decisions happen early. Sync `dev` once right before Stage B or on conflict (following the complete-tree single-reviewer delta re-check rule in [Ledger and completion](#ledger-and-completion)); skip unnecessary mid-Stage-A merges from `dev` (especially on parity-gate PRs that must recapture goldens).
- Cite the written rule each finding breaks in the spec, design decision record, standards doc or threat model. Send any proposed new rule to the orchestrator as a spec question. Decide it once, record it in the spec and use that decision in later rounds. A confirmed defect in behaviour that reaches learners or staff still blocks the applicable gate when no written rule names it.
- Start every review and re-check, including Stage A, Stage B and delta re-checks, with `CLEAN FOR <dark-merge|full> BAR at <sha>` or `NOT CLEAN at <sha>`. Select the applicable bar and report every finding after the verdict.
- Stop the review loop and change the design before running more rounds if the count of confirmed medium-or-higher findings fails to decrease across three consecutive rounds or most new findings are in code added by the previous fix. For a dark merge, count only merge-blocking findings and exclude filed activation blockers. The existing eight-round escalation still applies.
- Reviewers run targeted tests and probes locally; CI runs the full suite and applicable feature gates. Reviewers may reuse a dedicated persistent warm read-only worktree per review slot outside the active workspace, kept clean on detached HEAD (`git checkout --detach <SHA>`), skipping `pnpm install` when `pnpm-lock.yaml` matches. When GitHub CI's lint/typecheck job is already green on that exact head SHA, skip redundant full local `tsc` and focus local runs on targeted Vitest suites, mutation probes, and state-machine checks.
- Apply the standing orchestration practice from 2026-12-02 alongside the review workflow. Agents stop only processes they started, by PID. Pattern-based kills are prohibited.
- Write briefs in neutral product-correctness terms so reviewers can complete them. Use the [Stage A review brief template](../../../docs/agents/review-brief-template.md) and point Learn reviewers to the [numbered standards](../../../docs/agents/learn-standards.md).

## Stage A: Astra 6.2 loop

Run independent Astra 6.2 (`codex`, `gpt-6.2-astra`) reviews against the current head using the Stage A effort precedence rule above (`"ultra"` takes precedence for Round 1 full audits and any high-risk `#642`, security, or schema round; `"high"` for lower-risk iterative fix checks and narrow lower-risk delta re-checks), subject to the parallel and tiered delta rules above. Rotate a different lens each round, choosing the next by risk:

- Operational wiring, ordinary repo PRs / fresh checkouts, and post-merge `dev` impact (required in Round 1b, or Round 1 when sequential).
- Correctness and spec fit: use the **Standards** and **Spec** axes in [/code-review](../code-review/SKILL.md).
- Server authority, security, and privacy.
- Failure modes, idempotency, and concurrency.
- Tests that actually prove behaviour.
- Integration and regressions.
- For UI, accessibility and fidelity to the approved design in `docs/design/<slug>/`.

Fix confirmed findings with Gemini 4 Neon (or the approved quota fallback ladder when Neon quota is exhausted), except UI fixes use Opus 5.5 unless an owner override applies. Then review the new head with a fresh reviewer. Keep low-risk rounds small; do not require every lens when the stop rule is already met.

**For the full gate, high confidence requires two consecutive fresh rounds with no confirmed finding of medium severity or higher, at the same head SHA (or an eligible single focused delta re-check under the tiered delta rule above, which never bypasses two clean Stage A rounds), and passing repository checks at that head.** Require CI coverage of `pnpm verify` plus relevant feature gates such as `pnpm verify:learn-v2-beta`. A failed, blocked, or unrun required check cannot pass. Any new commit resets the clean-round count; never carry it to another SHA.

After **8 Stage A rounds** without high confidence, stop and escalate to the human dev. Fixes and head changes do not reset that budget. If the same confirmed finding returns after **two fix attempts** at any stage, stop and escalate. Never quietly pass a non-converging loop.

## Stage B: Independent cross-family sign-off

Start only after Stage A passes. Run a fresh cross-family Stage B review of the full change — `antigravity` / `gemini-4-neon` (`thought_level: "high"` standard; `"xhigh"` on release-blocking, UI-a11y, or schema gates), returning to `claudeAgent` / `claude-opus-5-5` once Claude billing is active — covering what the Stage A loop may have missed. Allow **at most two Stage B review rounds**:

1. If the first review has no confirmed issue, finish; do not run a second just to use it.
2. If it finds a confirmed issue, fix with Gemini 4 Neon at the thought level the fix needs (Opus 5.5 for UI unless an owner override applies). Commit the fixes and confirm required checks pass at that head. Then run the second fresh Stage B review against the full updated change; when that Stage B reviewer shares a model family with the actual fixer, pair it with a fresh cross-family delta re-check from an approved family independent of the fixer (`codex` / `gpt-6.2-astra` at `high` for Neon or Opus fixes; escalate if no independent family is available).
3. If the second review has no confirmed issue (and any required cross-family check is clean), finish. Otherwise, fix its confirmed issues, commit, and confirm required checks pass. Run **one fresh cross-family re-check limited to those fixes**, choosing an approved reviewer family independent of the actual fixer (`codex` / `gpt-6.2-astra` at `high` by default for Neon or Opus fixes; another approved independent family if an owner-authorized fixer ran on Codex; stop and escalate if no independent family is available). If it confirms a real problem, stop and escalate to the human dev. There is no third Stage B review.

These Stage B fixes follow the sequence above. Unrelated head changes during either stage require restarting Stage A. Any unresolved high-severity issue blocks completion and goes to the human dev; never merge on that state.

## Ledger and completion

Before merging, record the ledger in the PR description or a comment. For **every round**, include provider and model (including any fallback tier used), effort or thought level, lens (or tiered delta re-check scope), reviewed head SHA, findings raised, dismissals with reasons, fixes with commit SHAs, and check results. Record the final required check status and head SHA, including after Stage B fixes and its final re-check when used.

The gate passes only when its required reviews and checks have passed and the ledger's final head SHA equals the current PR head. Check that equality before merging. A later head change voids the pass. A `dev` sync merge, rebase, or conflict resolution may use the single-reviewer delta re-check path only when the complete tree delta `git diff <old-head-sha> <new-head-sha>` (including changes inherited from the new base, with `git range-diff` as supporting evidence for the patch series) is confirmed behaviour-preserving by one fresh Stage A (`codex` / `gpt-6.2-astra`) re-check using the Stage A effort rule (`high` for narrow, lower-risk deltas; `ultra` when the delta includes high-risk `#642`, security, or schema changes), with passing checks at the new head recorded in a new ledger segment. If behaviour preservation cannot be confirmed across the complete delta, or for any other change, restart full Stage A at the new head against the original comparison base, then Stage B. Report blocked or escalated states explicitly.
