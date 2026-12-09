# 4-Way Max-Capacity Reviewer Benchmark (2026-12-09)

**Protocol:** Blind read-only `review-gate` evaluation on 3 frozen real Budds PR heads across 3 distinct engineering domains (`#824` backend model routing/gateway at `26f503a1`, `#825` Convex transactional ledger/export/privacy at `00e9e9ef`, `#827` frontend Vue/Design/WCAG a11y at `530fdb8d`). All 4 models received the exact same frozen head SHA, identical review prompt, and zero visibility into peer findings; `git status --porcelain` was verified empty before and after every run. Every finding was independently ground-truth verified against source code, specs, ADRs, and tests.

## 1. Models & Max-Capacity Settings Tested

| Model | Provider Instance | Exact Model ID | Max-Capacity Setting | Quota Pool |
|---|---|---|---|---|
| **Astra 6.2** | `codex` | `gpt-6.2-astra` | `{"reasoningEffort": "ultra"}` | Codex |
| **Sol 6.2** | `codex` | `gpt-6.2-sol` | `{"reasoningEffort": "ultra"}` | Codex |
| **Neon** | `antigravity` | `gemini-4-neon` | `{"thought_level": "xhigh"}` | Antigravity (cap `<= 5`) |
| **Sol 6.1** | `codex` | `gpt-6.1-sol` | `{"reasoningEffort": "ultra"}` | Codex |

## 2. Overall 3-PR Cumulative Scorecard (64 Deduplicated Ground-Truth Code Defects)

*(Excludes transient pending CI check on PR #827 which all 4 models accurately reported; all 12 blind runs achieved 0 false positives.)*

| Metric | **Astra 6.2 (`ultra`)** | **Sol 6.2 (`ultra`)** | **Neon (`xhigh`)** | **Sol 6.1 (`ultra`)** |
|---|---:|---:|---:|---:|
| **Ground-Truth Defects Caught (of 64)** | **51 / 64 (79.7%)** | 43 / 64 (67.2%)* | 23 / 64 (35.9%) | 20 / 64 (31.2%) |
| **Precision (`confirmed / raised`)** | **100.0%** (51/51) | **100.0%** (42/42) | **100.0%** (23/23) | **100.0%** (20/20) |
| **False findings (count)** | **0** | **0** | **0** | **0** |
| **Confirmed by Severity (`P0 / P1 / P2 / P3`)** | `0 / 10 / 38 / 3` | `0 / 11 / 27 / 4`* | `0 / 8 / 11 / 4` | `0 / 7 / 12 / 1` |
| **Unique Verified Catches** | **9** | 6 | **7** | **0** |
| **Actionability & Root-Cause Depth (1–5)** | **4.90 / 5** | **4.93 / 5** | **4.77 / 5** | 4.13 / 5 |
| **Avg Wall-Clock Latency (3 PRs)** | 701.7s (11.7m) | 699.0s (11.6m) | 646.2s (10.8m) | **645.5s (10.8m)** |
| **Reliability Across All Runs** | **100% (0 aborts)** | **Degraded** *(Daybreak safety-filter abort on PR #824 follow-up)* | **100% (0 aborts)** | **100% (0 aborts)** |

*\*Sol 6.2 raised 42 numbered findings (100% precision) mapping to 43 ground-truth defects because one PR #825 bullet consolidated two distinct bugs.*

## 3. Pairwise Complementarity (Union Recall Across All 64 Real Bugs)

| Reviewer Pair | Family Diversity | Total Recall (of 64) | PR #824 (of 19) | PR #825 (of 30) | PR #827 (of 15) | Estimated Neon Reviewer Calls (clean PR)† |
|---|---|---:|---:|---:|---:|---|
| **Astra 6.2 + Neon** *(Adopted)* | **Cross-Family (Codex + Antigravity)** | **58 / 64 (90.6%)** | **17 / 19 (89.5%)** | 27 / 30 (90.0%) | **14 / 15 (93.3%)** | **1 of 3** (Stage B only) |
| Astra 6.2 + Sol 6.2 | Same-Family (Codex + Codex) | 57 / 64 (89.1%) | 17 / 19 (89.5%) | **28 / 30 (93.3%)** | 12 / 15 (80.0%) | 0 of 3 *(Sol 6.2 filter risk)* |
| Sol 6.2 + Neon | Cross-Family (Codex + Antigravity) | 55 / 64 (85.9%) | 16 / 19 (84.2%) | 26 / 30 (86.7%) | 13 / 15 (86.7%) | 1 of 3 *(Sol 6.2 filter risk)* |
| Astra 6.2 + Sol 6.1 | Same-Family (Codex + Codex) | 51 / 64 (79.7%; +0 over Astra 6.2 alone) | 15 / 19 (78.9%) | 25 / 30 (83.3%) | 11 / 15 (73.3%) | 0 of 3 *(dominated)* |

*†Reviewer-call estimate assumes a clean PR with 2 Stage A calls + 1 Stage B call = 3 reviewer calls (vs. 2 of 3 on Neon when Neon ran Stage A and Opus ran Stage B, or 3 of 3 if Neon ran both stages). Excludes fixer turns and Stage B reruns.*

## 4. Adopted Policy Decision (2026-12-09)

Codified in `.agents/skills/review-gate/SKILL.md`, `AGENTS.md`, and `CLAUDE.md`. The benchmark above tested `gpt-6.2-astra` at `ultra` and `gemini-4-neon` at `xhigh` (`58 / 64`, 90.6% union recall); the standard `high` iterative settings, manual fallback rule, and future billing return to `claude-opus-5-5` are owner policy:

1. **Stage A (Primary Deep Review & Remediation Loops):** `codex` / `gpt-6.2-astra` (`reasoningEffort: "ultra"` takes precedence for Round 1 full audits and any high-risk `#642`, security, or schema round; `"high"` applies to lower-risk iterative fix checks and narrow lower-risk delta re-checks).
2. **Stage B (Independent Cross-Family Final Sign-Off):** `antigravity` / `gemini-4-neon` (`thought_level: "high"` standard; `"xhigh"` on release-blocking, UI-a11y, or schema gates), returning to `claudeAgent` / `claude-opus-5-5` once Claude billing resumes.
3. **Retired / Fallback:** `gpt-6.1-sol` is retired (`0/64` unique catches, strictly dominated); `gpt-6.2-sol` is kept strictly as manual fallback only due to Daybreak cybersecurity filter aborts on security/privacy review outputs.
