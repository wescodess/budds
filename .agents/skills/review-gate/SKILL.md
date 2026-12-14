---
name: review-gate
description: Run before an implementation PR is ready or merged. Enforces the Lean Beta Reset (4 Real Beta Safety Invariants, 1-2 run review cap): 1x Tuned Sol 6.1 (gpt-6.1-sol @ max for full code/runtime Stage A, high for narrow deltas and docs-only PRs) with the 7-point Astra-6.3-style Daybreak-safe protocol, conditional Astra 6.3 Stage B only on high-risk auth/security/privacy/schema/release-gate PRs, pre-flight guardrails, verified fixes, and a ledger tied to the final head.
---

# Review gate

The orchestrator runs this gate on a committed merge unit or PR, verifies findings, and coordinates fixes. Reviewers are read-only; fixers never review their own fix. Fix small review findings (`<= 30` non-test lines) directly in the worktree rather than spawning a fixer delegate. An agent that cannot delegate must hand back to the orchestrator.

## Routing and preparation

Use a new `delegate_task` with fresh context for every review and re-check; never resume a previous reviewer. Call `orchestrator_capabilities` once before the first delegation. If a required model is unavailable for any reason other than Gemini 4 Neon quota exhaustion, report the blocker instead of substituting.

- **Development, fixes, and temporary UI/UX routing (`antigravity` / `gemini-4-neon`; Opus temporarily OFF):** `claude-opus-5-5` is temporarily **OFF** on both `claudeAgent` and `antigravity` until the owner explicitly re-enables Opus. All dev, fixes, and UI/UX work currently route to `antigravity / gemini-4-neon`: use `target.options.thought_level: "xhigh"` with the mandatory [5-Point Neon Opus-Bar Protocol](../../../docs/agents/neon-dev-guardrails.md#5-point-neon-opus-bar-protocol) for UI/UX design concepts, new components/screens, visual polish, and complex cross-surface `app/**` <-> Convex wiring, and `target.options.thought_level: "high"` for localized backend, docs, and small fixes (`<= 30` non-test lines fixed directly in the worktree). Require the `G-01`..`G-08` pre-push self-audit ([Neon dev guardrails](../../../docs/agents/neon-dev-guardrails.md)), `pnpm typecheck:convex`, ESLint, and targeted tests **before pushing**. Human visual approval under [ui-design-gate](../ui-design-gate/SKILL.md) remains strictly mandatory (never bypassed by the temporary model override); once the owner re-enables Opus, UI/UX work and UI fixes return to the standing default in [ui-design-gate](../ui-design-gate/SKILL.md#model-routing) (`claudeAgent` / `claude-opus-5-5`).
- **Stage A — Every PR (`1× Tuned codex / gpt-6.1-sol` @ `max` full code/runtime, `high` docs-only):** Run **`1×`** (NOT `2×` parallel) **`codex / gpt-6.1-sol`** at **`reasoningEffort: "max"`** for full code/runtime reviews and **`reasoningEffort: "high"`** for docs-only PRs (NEVER `"ultra"` on routine PRs) using the mandatory **7-Point Astra-6.3-Style Daybreak-Safe Review Protocol** in [review-brief-template.md](../../../docs/agents/review-brief-template.md#tuned-sol-61-gpt-61-sol-7-point-astra-63-style-daybreak-safe-review-protocol). If Daybreak ever triggers, do not retry `gpt-6.1-sol` — fall back immediately to `codex / gpt-6.3-astra @ high` and record the fallback in the review ledger.
- **Narrow delta rule (no resetting clean reviews):** Follow-up fixes touching only tests, docs, or `<= 30` non-test lines are verified with targeted tests + CI (or **`1×` focused `codex / gpt-6.1-sol @ high`** delta check using the 7-point protocol if runtime logic changed) — **NEVER** restart a full multi-round review loop. Hard cap: **2 fix cycles** per PR, then stop and escalate to the human dev.
- **Stage B — Conditional high-risk gates ONLY (`codex / gpt-6.3-astra`):**
  - **SKIP Stage B completely** on ordinary feature, UI, bugfix, and docs PRs once `1× Tuned gpt-6.1-sol` (`"max"` full code/runtime, `"high"` docs-only) + CI (`20/20`) are green.
  - Run **`1× codex / gpt-6.3-astra` @ `high`** (`"xhigh"` only for schema or auth) **ONLY** on high-risk **auth, security/privacy isolation (`#20`), schema, or release-gate** PRs.
  - Reserve **`"ultra"`** strictly for the final integrated pre-release **`#817`** audit — **NEVER** on routine per-PR reviews.
- **Closed-loop immunity rule:** Every `gemini-4-neon` implementer, fixer, or UI/UX brief must require reading [Neon dev guardrails](../../../docs/agents/neon-dev-guardrails.md) pre-flight and including a concise `G-01`..`G-08` Guardrail Self-Audit in the pre-push summary before invoking Stage A review (plus the [5-Point Neon Opus-Bar Protocol](../../../docs/agents/neon-dev-guardrails.md#5-point-neon-opus-bar-protocol) and User-Journey Seam Trace for UI/UX and complex cross-surface `app/**` <-> Convex work). After every confirmed review finding, promote it to automated tests, lint rules, ratchets, or build-artifact assertions first, then update [Neon dev guardrails](../../../docs/agents/neon-dev-guardrails.md) only if it represents a genuinely new error class (without bloating the ledger).
- **Concurrency cap and quota fallback:** Keep **`<= 3` concurrent PRs** and prune merged worktrees promptly. Keep at most `5` active Gemini 4 Neon runs across all hosts (`<= 3` on the primary host, plus up to `2` light tasks or `1` RAM-heavy task such as `vue-tsc`, `nuxt build`, `pnpm install`, or `gate.mjs check` on a secondary 8 GB host). While `claude-opus-5-5` is temporarily OFF on both `claudeAgent` and `antigravity`, do not invoke Opus quota-fallback rungs — report Neon quota exhaustion as a blocker until quota resets or the owner re-enables Opus. Once Opus is re-enabled, **Neon quota exhaustion only** resumes the owner-approved 3-tier ladder — `antigravity` / `gemini-4-neon` -> `antigravity` / `claude-opus-5-5` (`target.options.thought_level: high`) -> `claudeAgent` / `claude-opus-5-5` (`target.options.effort: high`) — returning to Neon once quota resets and recording every fallback run in the ledger. Never allow a fixer model family to hold sole uncorroborated sign-off on its own fix: when development/fixes run on Neon (or Opus once re-enabled), `codex` (`Tuned gpt-6.1-sol` in Stage A, plus `gpt-6.3-astra` in high-risk Stage B) provides cross-family independence; if an owner-authorized fixer ever ran on Codex, require a fresh cross-family re-check from an approved non-Codex family (`antigravity` / `gemini-4-neon`, or `claudeAgent` / `claude-opus-5-5` once re-enabled), or stop and escalate to the human dev if no independent family is available.

UI fixes at either stage follow [ui-design-gate](../ui-design-gate/SKILL.md#model-routing) (currently `antigravity / gemini-4-neon` under the temporary Opus-OFF override — `thought_level: "xhigh"` with the 5-Point Neon Opus-Bar Protocol for visual polish/complex wiring, `"high"` for small `<= 30` non-test-line fixes — returning to Opus 5.5 as the standing default once re-enabled by the owner). Reviewers stay as specified above; only fixers change. UI fixers read the approved inputs in `docs/design/<slug>/`; material design changes return through that gate.

Pin the comparison base and current head SHA. Give each reviewer the ticket or spec, the diff to that head, relevant standards and design records, an explicit threat model (for example, honest repo code versus adversarial untrusted input, so reviewers target real defects instead of contrived obfuscation), their review scope, and already-dismissed findings with reasons. Review the pinned snapshot; discard a round if its head changes while it runs.

Require each finding to include **file and line, severity (`P0`, `P1`, material `P2`, or non-blocking `P2-low`/`P3`), concrete failure scenario, evidence, and confidence**. Suppress non-defect noise (comment/JSDoc nits, style preferences, hypothetical multi-fault races). Apply **two-tier signal-over-noise triage**:

- **Tier 1 (Blocking):** Confirmed `P0`/`P1` ship-stoppers and **material `P2`** defects that breach one of the **4 Real Beta Safety Invariants** in [Bar for merging to `dev`](#bar-for-merging-to-dev). The orchestrator verifies each claim against the spec and code before acting, records dismissals with reasons, and fixes confirmed blocking findings (directly in the worktree when `<= 30` non-test lines). Commit fixes before delta verification.
- **Tier 2 (Non-blocking — `#843` `Post-Beta Hardening`):** Genuine low-impact **`P2-low` / `P3`** defects do not block merge (full or dark-merge), do not fail narrow delta checks, do not trigger extra mid-PR fix rounds, and are **never** attached as blocking `#642` sub-tickets. Group them as non-blocking bullets on `#843` (`Post-Beta Hardening`) with severity, `file:line`, and concrete repro.
- **Hard ban on Scope Hydra:** Do **NOT** spawn new blocking `#642` sub-tickets for theoretical multi-fault chains (such as interrupted 1-row migrations across 73+ owners, single-flag mid-migration rollbacks, or legacy byte-trim differences).

## Pre-push proof gate

Before pushing an initial PR into Stage A and before pushing fix commits, the implementer verifies and records a proof summary in the PR description or round handoff:

- **Guardrail self-audit (`G-01`..`G-08`):** Read [Neon dev guardrails](../../../docs/agents/neon-dev-guardrails.md) pre-flight and record a concise `G-01`..`G-08` Guardrail Self-Audit table (`PASS` with proof or `N/A` with reason) before invoking Stage A review.
- **Local pre-push checks:** Run `pnpm typecheck:convex`, ESLint, and targeted tests **before pushing** (mark explicitly `N/A` on pure docs/policy-only PRs where applicable).
- **Mutation/revert proof:** For every new guard or bug fix, temporarily break or revert the guard/fix and confirm the test fails, then restore it and confirm the test passes, proving tests are not vacuous.
- **Live wiring proof:** Confirm every new validator, ledger, or guard is wired into its real production or CI entrypoint, not exercised only by fixture tests.
- **Monotonic generation tokens:** For stateful async UI or session controllers, add a monotonic generation token from commit 1 and check it before state writes, after `nextTick`, and in `finally`.
- **Real-repo smoke checks:** For shared tooling or infrastructure PRs, run live-repo smoke checks against the live inventory, a fresh checkout without `.nuxt/`, and an ordinary doc edit such as `CONTEXT.md`.

## Dark merge and activation

Use the dark-merge tier only for default-off work in an effort the owner has placed under an activation issue. The current effort is Learn measurement, Phase C and then Phase D as it lands, under [#642](https://github.com/wescodess/budds/issues/642). Pin the activation issue before review. Other efforts use the full gate.

### Bar for merging to `dev`

Under the **Owner-Approved Lean Beta Reset (`#642` Trim)**, **ONLY block merges to `dev` on these 4 Real Beta Safety Invariants**:

1. **No cross-user or Learn Standard `#20` leaks** — no answer keys, rubrics, grading criteria, or other learners' data exposed regardless of flag state.
2. **`$25/mo` Exa reservation ceiling & canonical rights-withdrawal fail-closed** — no runaway spend, no serving withdrawn/suppressed sources.
3. **Green CI (`20/20`) & additive-only schema** — no broken builds, no destructive index/table changes.
4. **Feature works end-to-end** — real registered entrypoints wired cleanly, no runtime/UI crashes.

**Hard ban on Scope Hydra:** Do **NOT** spawn new blocking `#642` sub-tickets for theoretical multi-fault chains (interrupted 1-row migrations across 73+ owners, single-flag mid-migration rollbacks, legacy byte-trim differences). Group genuine low-impact `P2-low`/`P3` items as non-blocking bullets on `#843` (`Post-Beta Hardening`).

Classify every confirmed **Tier 1** finding (`P0`/`P1` ship-stopper or material `P2` defect) as **merge-blocking** if it breaches any of the 4 Real Beta Safety Invariants, or **activation-blocking** if it is a concrete, material enabled-behaviour defect gated behind default-off flags (never a theoretical Scope Hydra chain or `P2-low`/`P3` item). Once `1× Tuned codex / gpt-6.1-sol` Stage A (`"max"` full code/runtime, `"high"` docs-only; plus `1× codex / gpt-6.3-astra` Stage B only if the PR is a high-risk auth, security/privacy `#20`, schema, or release-gate PR) and CI (`20/20`) are green with zero merge-blocking defects, merge to `dev`. File only genuine material enabled-behaviour activation blockers on `#642`, and log real `P2-low`/`P3` items as non-blocking bullets on `#843`.

### Before enabling a capability

Close genuine activation blockers on `#642`, satisfy the documented activation holds, and pass the final integrated pre-release **`#817`** audit (`codex / gpt-6.3-astra @ ultra` is strictly reserved for this final integrated pre-release `#817` audit). For Learn measurement, the holds include reviewing the documented viewer residuals before granting report access outside the core team. Enabling flags in production remains a human owner decision.

Record the activation ledger on the activation issue. Enable the gated activation commit or a candidate whose complete tree delta `git diff <gated-activation-sha> <candidate-sha>` (including changes inherited from any new base, with `git range-diff` as supporting evidence) is confirmed behaviour-preserving by `1× Tuned codex / gpt-6.1-sol @ high` with the 7-point protocol (immediate `codex / gpt-6.3-astra @ high` fallback on Daybreak), or `1× codex / gpt-6.3-astra @ high` (`"xhigh"` for schema/auth) if the delta touches high-risk auth, security/privacy `#20`, schema, or release gates, plus green CI (`20/20`). If behaviour preservation cannot be confirmed, run the integrated pre-release audit at the new candidate commit.

## Review mechanics for all work

- Keep each PR to one ticket and about 1,000 changed lines outside tests. Split larger changes into separate tickets and PRs. Maintain **`<= 3` concurrent PRs** and prune merged worktrees promptly.
- **Lean 1–2 run review cap:** Run **`1×` (NOT `2×` parallel) `Tuned codex / gpt-6.1-sol`** (`"max"` for full code/runtime reviews, `"high"` for docs-only PRs) in Stage A using the mandatory **7-Point Astra-6.3-Style Daybreak-Safe Review Protocol** ([review-brief-template.md](../../../docs/agents/review-brief-template.md#tuned-sol-61-gpt-61-sol-7-point-astra-63-style-daybreak-safe-review-protocol)), covering runtime state-transition probes, output-surface field-origin audit, cross-layer payload & branch-precedence checks, operational/wiring and 1-hop blast-radius checks, and built-artifact checks in a single thorough pass. Add **`1× codex / gpt-6.3-astra @ high`** (`"xhigh"` only for schema or auth) Stage B **ONLY** for high-risk auth, security/privacy isolation (`#20`), schema, or release-gate PRs.
- **Narrow delta rule (no resetting clean reviews):** Follow-up fixes touching only tests, docs, or `<= 30` non-test lines are verified with targeted tests + CI (or **`1×` focused `codex / gpt-6.1-sol @ high`** delta check with the 7-point protocol if runtime logic changed) — **NEVER** restart a full multi-round review loop. Fix small findings (`<= 30` non-test lines) directly in the worktree rather than spawning a fixer delegate.
- **Hard 2-fix-cycle cap:** Allow at most **2 fix cycles** per PR. If blocking Tier 1 defects remain after 2 fix cycles (or the same confirmed defect returns), stop and escalate to the human dev. Never quietly pass a non-converging loop.
- Surface copy, token, and policy deviations during Stage A so owner decisions happen early. Sync `dev` once right before merge or on conflict (using the narrow delta / behaviour-preserving sync rule in [Ledger and completion](#ledger-and-completion)); skip unnecessary mid-review merges from `dev`.
- Cite the written rule each finding breaks in the spec, design decision record, standards doc, or threat model. Send any proposed new rule to the orchestrator as a spec question. A confirmed defect that breaches one of the 4 Real Beta Safety Invariants still blocks even when no written rule names it.
- **Mandatory Anti-Short-Circuit Checklist + Verdict:** Require every review and re-check to emit an explicit `PASS` / `DEFECT` / `N/A` line with concrete evidence for **each of the 4 Lean Beta Safety Invariants and all 7 protocol steps** before emitting the verdict line `CLEAN FOR <dark-merge|full> BAR at <sha>` (no confirmed Tier 1 blocking defects) or `NOT CLEAN at <sha>`. Report confirmed blocking findings and any non-blocking `#843` (`Post-Beta Hardening`) bullets alongside the verdict.
- Reviewers run targeted tests and probes locally; CI runs the full `20/20` suite and applicable feature gates. Reviewers may reuse a dedicated persistent warm read-only worktree per review slot outside the active workspace, kept clean on detached HEAD (`git checkout --detach <SHA>`), skipping `pnpm install` when `pnpm-lock.yaml` matches. When GitHub CI's lint/typecheck job is already green on that exact head SHA, skip redundant full local `tsc` and focus local runs on targeted Vitest suites, `/tmp` Vite-plugin probes, and state-machine checks.
- Apply the standing orchestration practice from 2026-12-02 alongside the review workflow. Agents stop only processes they started, by PID. Pattern-based kills are prohibited.
- Write briefs and findings strictly in neutral product-correctness terms (`invariant mismatch`, `unexpected fallback`, `unintended field visibility`, `boundary check`, `contract divergence`, `state transition defect` — never `bypass`, `exploit`, `adversarial`, `attack`, `malicious`, or `spoof`). Use the [review brief template](../../../docs/agents/review-brief-template.md) and point Learn reviewers to the [numbered standards](../../../docs/agents/learn-standards.md).

## Stage A: Tuned Sol 6.1 review

Run **`1×` (NOT `2×` parallel) `codex / gpt-6.1-sol`** at **`reasoningEffort: "max"`** for full code/runtime reviews and **`reasoningEffort: "high"`** for docs-only PRs (NEVER `"ultra"` on routine PRs) against the current head using the mandatory **7-Point Astra-6.3-Style Daybreak-Safe Review Protocol** from [review-brief-template.md](../../../docs/agents/review-brief-template.md#tuned-sol-61-gpt-61-sol-7-point-astra-63-style-daybreak-safe-review-protocol). If Daybreak ever triggers, fall back immediately to **`codex / gpt-6.3-astra @ high`** and record the fallback in the ledger.

The single Stage A pass covers all applicable dimensions scoped to the diff:

- The **4 Real Beta Safety Invariants** (cross-user / `#20` isolation, `$25/mo` Exa ceiling & canonical rights-withdrawal fail-closed, green CI `20/20` & additive-only schema, end-to-end registered wiring with zero runtime/UI crashes).
- Operational wiring, ordinary repo PRs / fresh checkouts, and post-merge `dev` impact.
- Correctness and spec fit: the **Standards** and **Spec** axes in [/code-review](../code-review/SKILL.md).
- Boundary checks, field-origin isolation, cross-layer payload/validator parity, multi-branch state precedence, failure modes, idempotency, and concurrency.
- Tests that actually prove behaviour and built-artifact / SSR prefetch parity when UI or routes are touched.
- For UI, accessibility and fidelity to the approved design in `docs/design/<slug>/`.

If Stage A confirms blocking Tier 1 findings:

1. Fix small findings (`<= 30` non-test lines) directly in the worktree; dispatch larger fixes to Gemini 4 Neon (`high` for localized backend/docs, `xhigh` with the [5-Point Neon Opus-Bar Protocol](../../../docs/agents/neon-dev-guardrails.md#5-point-neon-opus-bar-protocol) for UI/UX polish or complex cross-surface `app/**` <-> Convex wiring; UI fixes return to Opus 5.5 once re-enabled under [ui-design-gate](../ui-design-gate/SKILL.md#model-routing)). Apply [Neon dev guardrails](../../../docs/agents/neon-dev-guardrails.md), run `pnpm typecheck:convex`, ESLint, and targeted tests before pushing, and promote confirmed findings into automated tests, lint rules, ratchets, or build-artifact assertions first.
2. Verify the fix under the **Narrow Delta Rule**:
   - Fixes touching only tests, docs, or `<= 30` non-test lines: verify with targeted tests + green CI (`20/20`), plus **`1×` focused `codex / gpt-6.1-sol @ high`** delta check (with the 7-point protocol) if runtime logic changed — **never** restart a full multi-round review loop.
   - Larger runtime fixes (`> 30` non-test lines): run **`1×` fresh `codex / gpt-6.1-sol @ max`** on the updated head using the 7-point protocol.
3. **Hard cap: 2 fix cycles per PR.** If blocking defects remain after 2 fix cycles (or the same defect returns), stop and escalate to the human dev.

Stage A passes when the Anti-Short-Circuit Checklist is complete, no blocking Tier 1 findings remain under the applicable bar, and CI (`20/20`) plus relevant feature gates (such as `pnpm verify:learn-v2-beta`) are green at the final head SHA. Non-blocking Tier 2 (`P2-low`/`P3`) items are grouped on `#843` (`Post-Beta Hardening`) and never block Stage A.

## Stage B: High-risk cross-family sign-off

- **Ordinary feature, UI, bugfix, and docs PRs:** **SKIP Stage B completely** once `1× Tuned codex / gpt-6.1-sol` (`"max"` full code/runtime, `"high"` docs-only) + CI (`20/20`) are green. Record `Stage B: SKIPPED (ordinary PR)` in the review ledger.
- **High-risk PRs ONLY (auth, security/privacy isolation `#20`, schema, or release-gate):** After Stage A and CI pass, run **`1×` fresh independent `codex / gpt-6.3-astra` @ `reasoningEffort: "high"`** (`"xhigh"` **only** for schema or auth). Reserve **`"ultra"`** strictly for the final integrated pre-release **`#817`** audit — **NEVER** on routine per-PR reviews. Whenever an owner-authorized Codex run authored or fixed code on the PR, pair Stage B with an independent non-Codex check (`antigravity` / `gemini-4-neon`, or `claudeAgent` / `claude-opus-5-5` once re-enabled), or stop and escalate if independence cannot be established.
- **Stage B outcomes:**
  1. If `1× codex / gpt-6.3-astra` emits a complete Anti-Short-Circuit Checklist and `CLEAN`, finish and merge.
  2. If it confirms a blocking Tier 1 invariant defect, fix it (directly in the worktree if `<= 30` non-test lines, otherwise Gemini 4 Neon — `xhigh` with the 5-Point Neon Opus-Bar Protocol for UI/complex cross-surface wiring, `high` for localized backend — returning UI fixes to Opus 5.5 once re-enabled, applying [Neon dev guardrails](../../../docs/agents/neon-dev-guardrails.md) and closed-loop check promotion), run `pnpm typecheck:convex`, ESLint, and targeted tests, push, and verify with green CI (`20/20`) plus **`1×` focused `codex / gpt-6.3-astra`** delta re-check (`"high"`, or `"xhigh"` for schema/auth) on the fix. Respect the PR's **2-fix-cycle hard cap**: if a blocking defect still remains, stop and escalate to the human dev.

Unrelated head changes during review require re-verifying the new head. Any unresolved blocking invariant violation goes to the human dev; never merge on that state.

## Ledger and completion

Before merging, record the ledger in the PR description or a comment. Include:

- Provider and model (including any Daybreak fallback to `gpt-6.3-astra @ high` or Neon quota fallback tier), reasoning effort / thought level, and review scope (`Stage A: 1× Tuned gpt-6.1-sol @ max|high`, narrow delta check `@ high`, and `Stage B: SKIPPED (ordinary PR)` or `Stage B: 1× gpt-6.3-astra @ high|xhigh`).
- Reviewed head SHA and summary of the 4 Real Beta Safety Invariants + 7-point checklist status.
- Blocking Tier 1 findings raised (marking merge-blocking vs. genuine activation-blocking `#642` links under dark-merge), dismissals with reasons, fixes with commit SHAs, any non-blocking `#843` (`Post-Beta Hardening`) bullets logged, and final CI (`20/20`) check status.

The gate passes only when its required reviews and CI (`20/20`) checks have passed and the ledger's final head SHA equals the current PR head. Check that equality before merging. A later head change voids the pass unless verified as follows:

- A follow-up fix touching only tests, docs, or `<= 30` non-test lines uses the Narrow Delta Rule (targeted tests + green CI, plus `1×` focused `codex / gpt-6.1-sol @ high` delta check if runtime logic changed) recorded in a new ledger segment.
- A `dev` sync merge, rebase, or conflict resolution that is behaviour-preserving across `git diff <old-head-sha> <new-head-sha>` (with `git range-diff` as supporting evidence) is verified with targeted tests + green CI (plus `1×` focused `codex / gpt-6.1-sol @ high` delta check if conflict resolution touched runtime logic, or `1× codex / gpt-6.3-astra @ high` / `xhigh` if touching high-risk auth/security/privacy/schema) and recorded in a new ledger segment. If behaviour preservation cannot be confirmed, re-run Stage A (and high-risk Stage B if applicable) at the new head. Report blocked or escalated states explicitly.
