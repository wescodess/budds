# Local skill customizations

`implement` and `implement-spec` are maintained locally. `ui-design-gate` and `review-gate` are project skills. Their `skills-lock.json` entries use `sourceType: "local"` and point to their own directories under `.agents/skills/`.

## Update behaviour

Checked on 2026-11-05 against the published `skills@1.7.6` CLI. Project updates skip `local` entries. For remote entries, `computedHash` compares upstream content with the recorded hash; it does not protect edited installed files from replacement when upstream changes. Changing the hash alone is not protection. See the CLI's [update logic](https://github.com/vercel-labs/skills/blob/1a1d387ed4286e59aa43a2696cf02b3590061c91/src/update.ts) and [local lock format and hashing](https://github.com/vercel-labs/skills/blob/1a1d387ed4286e59aa43a2696cf02b3590061c91/src/local-lock.ts).

Keep these entries local when updating other skills. An explicit `skills add` from upstream can still replace a same-name skill; refresh these two manually and review the diff instead. Recheck this behaviour before adopting a newer CLI version.

## Upstream baselines

Both customized skills came from `mattpocock/skills`. The hashes below are the original folder hashes from this repository's lockfile, not commit IDs.

| Skill | Upstream path | Original computedHash |
| --- | --- | --- |
| `implement` | `skills/engineering/implement/SKILL.md` | `2139cfedf24791adbc839aaab6019cff158af1e28bfead020ec6e0ce01b3e74d` |
| `implement-spec` | `skills/in-progress/implement-spec/SKILL.md` | `91670f6f5239fc64da91c2b2f6ada62a27d2f0e8e18215fefe53feeea7a43801` |

## Reapply after a manual upstream refresh

1. Fetch upstream files outside the repository and merge changes into the local copies. Preserve their existing `agents/openai.yaml` files and relative `.claude/skills/` symlinks.
2. In both skills, before implementation, require [ui-design-gate](../../.agents/skills/ui-design-gate/SKILL.md) for every UI ticket and require reading its saved human-approved HTML and decision note before UI code. Keep independent non-UI work moving while approval waits.
3. In both skills, route UI/UX work and UI fixes under [ui-design-gate](../../.agents/skills/ui-design-gate/SKILL.md#model-routing) (Opus 5.5 `claudeAgent`/`claude-opus-5-5` by default, or an explicit current-directive owner override permitted for UI implementation or UI fixes), and other tickets to Gemini 4 Neon (`antigravity`, `gemini-4-neon`), using the quota fallback ladder in [review-gate](../../.agents/skills/review-gate/SKILL.md) when Neon quota is exhausted. Follow the gate's delegation and handback rules.
4. In `implement-spec` step 1, require a blocking shared-contract ticket agreeing types and API shape before dependent frontend and backend tickets start. In step 4, run those tickets concurrently wherever the frontier allows, with backend work proceeding while UI approval waits once its own blockers resolve.
5. Replace the `/code-review` instruction in both implementation skills with [review-gate](../../.agents/skills/review-gate/SKILL.md), run by the orchestrator after committing. In `implement-spec` step 7, run once on the completed, integrated PR so ticket implementation stays parallel, not per trivial commit. Preserve the gate's model routing, UI fixer exception, stop rules, escalation, and final-head ledger. Leave `/code-review` itself unchanged as review guidance.
6. Preserve other upstream text and separately documented local customizations. Keep both project gate skills, their `agents/openai.yaml` files and relative `.claude/skills/` symlinks, and their pointers in `AGENTS.md` and `CLAUDE.md`.
7. Retain `sourceType: "local"` and `source: "./.agents/skills/<name>"` for each local skill; omit the remote `skillPath`. Recompute `computedHash` using the CLI's folder algorithm: recursively collect files except `.git` and `node_modules`, sort relative paths with JavaScript `localeCompare`, and SHA-256 each relative path followed by its file bytes, with no separators. Include `agents/openai.yaml`.
8. Parse the edited frontmatter and YAML, check symlinks and `git diff --check`, and verify a project-scoped update leaves the local skills unchanged in a temporary copy before committing.

## Project skill customizations

- **`review-gate` (v3 cross-family orchestration workflow):** Codifies the 2-family review routing grounded in the [2026-12-09 4-way benchmark](../research/review-gate-4way-benchmark-2026-12-09.md) (which tested `codex`/`gpt-6.2-astra` at `ultra` + `antigravity`/`gemini-4-neon` at `xhigh` for 58/64 union recall) and owner policy for operational effort tiers and billing transitions — Stage A primary deep review & remediation loops on `codex`/`gpt-6.2-astra` (`ultra` takes precedence for Round 1 full audits and any high-risk `#642` / security / schema round; `high` for lower-risk iterative fix checks and narrow lower-risk delta re-checks), independent cross-family Stage B sign-off on `antigravity`/`gemini-4-neon` (`xhigh` release-blocking / UI-a11y / schema gates; `high` standard; returning to `claudeAgent`/`claude-opus-5-5` once Claude billing resumes), `gpt-6.1-sol` retired, and `gpt-6.2-sol` manual fallback only — alongside the pre-push proof gate (mutation/revert proof, live entrypoint wiring proof, commit-1 monotonic generation tokens for stateful async UI/session controllers, and real-repo smoke checks), mandatory Round 1/1b operational and wiring lens with explicit brief threat models, tiered single-reviewer delta re-checks (`<= 30` changed non-test lines, test-only, or doc-only), persistent warm read-only review worktrees, `<= 5` active Neon runs across all hosts (`<= 3` primary, plus up to `2` light/review or `1` RAM-heavy task on a secondary 8 GB host) with the 3-tier quota-exhaustion fallback ladder (`antigravity`/`gemini-4-neon` -> `antigravity`/`claude-opus-5-5` -> `claudeAgent`/`claude-opus-5-5`), early Round 1 owner decisions, two-tier signal-over-noise triage (Tier 1 `P0`/`P1` + material `P2` blocking the active bar or filed as native activation blockers under dark-merge; Tier 2 `P2-low`/`P3` consolidated into non-blocking `Next-round backlog` follow-up issue(s); non-defect noise suppressed) aligned with the tuned Lens A/B [review brief template](review-brief-template.md), and a single `dev` sync point before Stage B or on conflict aligned with the complete-tree delta re-check path.
