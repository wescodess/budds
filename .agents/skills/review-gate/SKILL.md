---
name: review-gate
description: Run before an implementation PR is ready or merged. Require independent Gemini 4 Neon reviews to high confidence, then up to two Opus reviews, with verified fixes and a ledger tied to the final head.
---

# Review gate

The orchestrator runs this gate on a committed merge unit or PR, verifies findings, and dispatches fixers. Reviewers are read-only; fixers never review their own fix. An agent that cannot delegate must hand back to the orchestrator.

## Routing and preparation

Use a new `delegate_task` with fresh context for every review and re-check; never resume a previous reviewer. Call `orchestrator_capabilities` once before the first delegation. If a required model is unavailable, report the blocker instead of substituting.

- Gemini 4 Neon: provider `antigravity`, model `gemini-4-neon`, `target.options.thought_level: high` for reviews. Choose the thought level the fix needs for Neon fixers.
- Opus 5.5: provider `claudeAgent`, model `claude-opus-5-5`, `target.options.effort` chosen for risk or fix complexity.

All UI/UX work, including fixes in UI code at either stage, goes to Opus 5.5 under [ui-design-gate](../ui-design-gate/SKILL.md). Reviewers stay as specified below; only fixers change. UI fixers read the approved inputs in `docs/design/<slug>/`; material design changes return through that gate.

Pin the comparison base and current head SHA. Give each reviewer the ticket or spec, the diff to that head, relevant standards and design records, their lens, and already-dismissed findings with reasons. Review the pinned snapshot; discard a round if its head changes while it runs.

Require each finding to include **file and line, severity, concrete failure scenario, evidence, and confidence**. Style preferences are not findings. The orchestrator checks each claim against the spec and code before acting, records dismissals with reasons, and dispatches confirmed findings for fixes. Commit fixes before the next round.

## Dark merge and activation

Use the dark-merge tier only for default-off work in an effort the owner has placed under an activation issue. The current effort is Learn measurement, Phase C and then Phase D as it lands, under [#642](https://github.com/wescodess/budds/issues/642). Pin the activation issue before review. Other efforts use the full gate.

### Bar for merging to `dev`

All five conditions from [the Learn measurement activation gate (#642)](https://github.com/wescodess/budds/issues/642) must hold:

1. There are no confirmed P0 or P1 findings.
2. With the capabilities off, every registered function and HTTP route preserves `dev` behaviour and cost. Document reads and index ranges match, with an allowance for one extra compact range. An enumerating parity test checks this.
3. Regardless of flag state, learners and users without a live grant cannot see report data, another learner's data, answer keys or measurement items.
4. With the capabilities off, writes match `dev`. Schema changes are additive.
5. All required checks pass.

Classify every finding as **merge-blocking** if it breaches this bar or **activation-blocking** otherwise. For a dark merge, Stage A requires two fresh rounds at the same head with no merge-blocking findings and passing required checks. Any new commit resets the count. Run the existing Stage B procedure scoped to the merge bar. Before merging, file each confirmed activation-blocking finding as a GitHub issue and register it as a native blocker of the effort's activation issue.

### Before enabling a capability

Close every issue that blocks activation, satisfy the existing activation holds, and pass the full gate on the integrated feature at the activation commit. Run Stage A to two clean rounds under the full Stage A bar, then Stage B on the full change. For Learn measurement, the holds include reviewing the documented viewer residuals before granting report access outside the core team. Enabling flags in production remains a human owner decision.

Record the activation ledger on the activation issue. Enable the gated activation commit or a candidate whose complete tree delta has been confirmed behaviour-preserving. For a candidate, require a fresh Gemini 4 Neon high re-check of `git diff <gated-activation-sha> <candidate-sha>`, including changes inherited from any new base. Use `git range-diff` as supporting evidence for the patch series. Require passing checks at the candidate and record the re-check and checks in the activation ledger. If the complete delta cannot be confirmed behaviour-preserving, run the full gate at the new activation commit.

## Review mechanics for all work

- Keep each PR to one ticket and about 1,000 changed lines outside tests. Split larger changes into separate tickets and PRs.
- Two fresh, independent Stage A reviews may run in parallel at the same head. Rotate one reviewer's lens by risk and have the other cover the latest fix delta (the full diff before any fixes). Each review counts as one round toward the clean-round requirement, the eight-round budget and the three-round convergence window. A clean pair meets the two-round requirement. Combine the pair's findings that need fixes for this gate into one fixer brief and push once after the combined fix. Push once after fixes from a sequential review as well.
- Cite the written rule each finding breaks in the spec, design decision record, standards doc or threat model. Send any proposed new rule to the orchestrator as a spec question. Decide it once, record it in the spec and use that decision in later rounds. A confirmed defect in behaviour that reaches learners or staff still blocks the applicable gate when no written rule names it.
- Start every review and re-check, including Stage A, Stage B and delta re-checks, with `CLEAN FOR <dark-merge|full> BAR at <sha>` or `NOT CLEAN at <sha>`. Select the applicable bar and report every finding after the verdict.
- Stop the review loop and change the design before running more rounds if the count of confirmed medium-or-higher findings fails to decrease across three consecutive rounds or most new findings are in code added by the previous fix. For a dark merge, count only merge-blocking findings and exclude filed activation blockers. The existing eight-round escalation still applies.
- Reviewers run targeted tests and probes locally. CI runs the full suite and applicable feature gates.
- Apply the standing orchestration practice from 2026-12-02 alongside the review workflow. Agents stop only processes they started, by PID. Pattern-based kills are prohibited.
- Write briefs in neutral product-correctness terms so reviewers can complete them. Use the [Stage A review brief template](../../../docs/agents/review-brief-template.md) and point Learn reviewers to the [numbered standards](../../../docs/agents/learn-standards.md).

## Stage A: Neon loop

Run sequential, independent Gemini 4 Neon high reviews against the current head, subject to the parallel option above. Rotate a different lens each round, choosing the next by risk:

- Correctness and spec fit: use the **Standards** and **Spec** axes in [/code-review](../code-review/SKILL.md).
- Server authority, security, and privacy.
- Failure modes, idempotency, and concurrency.
- Tests that actually prove behaviour.
- Integration and regressions.
- For UI, accessibility and fidelity to the approved design in `docs/design/<slug>/`.

Fix confirmed findings with Gemini 4 Neon, except UI fixes use Opus 5.5. Then review the new head with a fresh reviewer. Keep low-risk rounds small; do not require every lens when the stop rule is already met.

**For the full gate, high confidence requires two consecutive fresh rounds with no confirmed finding of medium severity or higher, at the same head SHA, and passing repository checks at that head.** Require CI coverage of `pnpm verify` plus relevant feature gates such as `pnpm verify:learn-v2-beta`. A failed, blocked, or unrun required check cannot pass. Any new commit resets the clean-round count; never carry it to another SHA.

After **8 Stage A rounds** without high confidence, stop and escalate to the human dev. Fixes and head changes do not reset that budget. If the same confirmed finding returns after **two fix attempts** at any stage, stop and escalate. Never quietly pass a non-converging loop.

## Stage B: Opus reviews

Start only after Stage A passes. Run a fresh Opus 5.5 review of the full change, including what the Neon loop may have missed. Use effort appropriate to risk. Allow **at most two Opus review rounds**:

1. If the first review has no confirmed issue, finish; do not run a second just to use it.
2. If it finds a confirmed issue, fix with Gemini 4 Neon at the thought level the fix needs (Opus 5.5 for UI). Commit the fixes and confirm required checks pass at that head. Then run the second fresh Opus review against the full updated change.
3. If the second review has no confirmed issue, finish. Otherwise, fix its confirmed issues with Opus 5.5 at appropriate effort, commit, and confirm required checks pass. Run **one fresh Gemini 4 Neon high re-check limited to those fixes**, using a reviewer separate from the fixer. If it confirms a real problem, stop and escalate to the human dev. There is no third Opus review.

These Stage B fixes follow the sequence above. Unrelated head changes during either stage require restarting Stage A. Any unresolved high-severity issue blocks completion and goes to the human dev; never merge on that state.

## Ledger and completion

Before merging, record the ledger in the PR description or a comment. For **every round**, include model, effort or thought level, lens, reviewed head SHA, findings raised, dismissals with reasons, fixes with commit SHAs, and check results. Record the final required check status and head SHA, including after Stage B fixes and its final re-check when used.

The gate passes only when its required reviews and checks have passed and the ledger's final head SHA equals the current PR head. Check that equality before merging. A later head change voids the pass. A rebase or conflict resolution that `git range-diff` shows changes no behaviour needs a fresh Gemini 4 Neon high re-check of the delta and passing checks at the new head, in a new ledger segment. Any other change restarts Stage A at the new head against the original comparison base, then Stage B. Report blocked or escalated states explicitly.
