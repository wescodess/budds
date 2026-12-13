# Sol 6.2 (Tuned) vs. Astra 6.3 Head-to-Head Reviewer Benchmark (2026-12-12)

**Protocol:** Blind read-only `review-gate` evaluation on frozen PR `#847` head `1b306620ffbfff22d0fda1ced2348e9881d47dbc` against base `75f1cb91` (`75f1cb913baf50ea9d080435d283d65455561c6b`). We compared two parallel `codex` / `gpt-6.3-astra` runs at `ultra` reasoning effort (`R4a` and `R4b`) against one `codex` / `gpt-6.2-sol` run at `ultra` reasoning effort equipped with the 5 Astra-parity / Daybreak-safe brief tweaks now codified in [review-brief-template.md](../agents/review-brief-template.md#tuned-sol-62-gpt-62-sol-5-tweak-daybreak-safe-review-protocol). Every run operated on a clean working tree (`git status --porcelain` empty before and after), and every finding was ground-truth verified directly in source code.

## 1. Ground-Truth Defect Set (`PR #847`, 7 Confirmed Tier 1 Findings)

The ground-truth union across all runs contains **7 confirmed Tier 1 findings (`F1`–`F7`)**, all verified directly in source:

- **2 `P1` merge-blocking** findings
- **2 material `P2` merge-blocking** findings
- **3 material `P2` activation-blocking** findings

## 2. Head-to-Head Scorecard (`PR #847`, Base `75f1cb91`, Head `1b306620`)

| Metric | **Tuned Sol 6.2 (`ultra`, 1 run)** | **Astra 6.3 `R4a` (`ultra`)** | **Astra 6.3 `R4b` (`ultra`)** | **Astra 6.3 Pair (`R4a + R4b`)** | **Observed Hybrid Pairs (`R4a+Sol` / `R4b+Sol`)** | **Three-Run Union (`R4a + R4b + Sol`)** |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| **Provider / Model** | `codex` / `gpt-6.2-sol` | `codex` / `gpt-6.3-astra` | `codex` / `gpt-6.3-astra` | `codex` / `gpt-6.3-astra` (`2×`) | `1× Astra 6.3` + `1× Tuned Sol 6.2` | `2× Astra 6.3` + `1× Tuned Sol 6.2` |
| **Ground-Truth Recall (of 7)** | `5 / 7 (71.4%)` | `5 / 7 (71.4%)` | `4 / 7 (57.1%)` | `6 / 7 (85.7%)` *(misses `F6`)* | **`6 / 7 (85.7%)`** *(each pair: `R4a+Sol` misses `F7`; `R4b+Sol` misses `F2`)* | **`7 / 7 (100.0%)`** |
| **Precision (`confirmed / raised`)** | **`100%` (`5 / 5`)** | **`100%` (`5 / 5`)** | **`100%` (`4 / 4`)** | **`100%` (`6 / 6`)** | **`100%` (`6 / 6`)** | **`100%` (`7 / 7`)** |
| **Wall-Clock Latency** | **`~11m 40s` (`2.6×` faster)** | `~30m 00s` | `~30m 50s` | `~30m 50s` (parallel) | `~30m 00s`–`30m 50s` *(Sol finishes at `~11m 40s`)* | `~30m 50s` (3-way parallel) |
| **Daybreak Filter Status** | **`PASS` (`0` aborts)** | `PASS` (`0` aborts) | `PASS` (`0` aborts) | `PASS` (`0` aborts) | **`PASS` (`0` aborts)** | **`PASS` (`0` aborts)** |
| **Runtime Probes (Clean Tree)** | `10` paired Vite-plugin probes | `18+` paired probes | `10+` paired probes | `28+` paired probes | `28+` (`R4a+Sol`) / `20+` (`R4b+Sol`) | `38+` paired probes (all 3 runs) |
| **Unique Catches vs. Peer Model** | **`1`** (`F6`) | `1` (`F2`) | `1` (`F7`) | **`2`** (`F2`, `F7` vs. Sol) | Complementary (`F6` + `F2` or `F6` + `F7`) | **All `7` (`F1`–`F7`) covered** |

## 3. Complementarity & Unique Ground-Truth Catches

- **Tuned Sol 6.2 unique catch (`1`, missed by both Astra 6.3 runs):**
  - **`F6`:** Missing monotonic checkpoint guard in `recordSessionContentHeldOutResponseInTx`.
- **Astra 6.3 unique catches vs. Tuned Sol 6.2 (`2`):**
  - **`F2` (`P1`):** Unrouted Phase D access check (caught by `R4a`, Lens A).
  - **`F7` (`P2`):** Pre-Call-2 routing refusal retry (caught by `R4b`, Lens B).
- **Why Hybrid Stage A improves on homogeneous `2× Astra 6.3`:**
  - **Equivalent observed two-reviewer recall (`6/7` = `85.7%`) with complementary coverage:** Both observed hybrid combinations (`R4a + Sol` and `R4b + Sol`) matched `R4a + R4b` at `6/7 (85.7%)` while recovering `F6` (which both Astra 6.3 runs missed), adding genuine intra-Codex model diversity on top of cross-family Neon-vs-Codex separation; combining all three runs reached `7/7 (100%)`.
  - **Lower latency (`2.6×` faster on the Sol 6.2 slot):** Tuned Sol 6.2 completed in `~11m 40s` vs. `~30m 00s`–`30m 50s` for Astra 6.3, making it substantially faster for both the parallel Stage A second slot and narrow delta re-checks.
  - **Daybreak reliability restored under neutral framing:** With the 5-tweak Daybreak-safe brief (zero-edit `/tmp` Vite-plugin runtime probes, paired `(control, variant)` differential probing, output-surface field-origin audit, 1-hop blast-radius grep + built-artifact check, and strict neutral product-correctness vocabulary), Tuned Sol 6.2 achieved **`PASS` (`0` aborts)** and **`100%` precision (`5/5`)**.

## 4. Adopted Policy Decision (`1A` — Hybrid Stage A + Tuned Sol 6.2 Brief Recipe)

Codified in [review-gate](../../.agents/skills/review-gate/SKILL.md), [review-brief-template.md](../agents/review-brief-template.md), [AGENTS.md](../../AGENTS.md), and [CLAUDE.md](../../CLAUDE.md) (updating the `gpt-6.2-sol` manual-fallback-only restriction from the [2026-12-09 4-way benchmark](review-gate-4way-benchmark-2026-12-09.md) while keeping `gpt-6.1-sol` retired):

1. **Hybrid Stage A Pairs (Default for full parallel Stage A):** Dispatch `1× codex / gpt-6.3-astra` (`ultra` for code/runtime Round 1 and high-risk security, authority, privacy, schema, `#642`, or `#817` gates; `high` permitted for pure docs/policy-only PRs) + `1× Tuned codex / gpt-6.2-sol` (`ultra` for high-risk code/runtime; `high` for pure docs/policy-only PRs). Always supply Tuned Sol 6.2 with the 5-tweak Daybreak-safe brief from [review-brief-template.md](../agents/review-brief-template.md#tuned-sol-62-gpt-62-sol-5-tweak-daybreak-safe-review-protocol), and fall back immediately to `codex / gpt-6.3-astra` if Daybreak ever triggers.
2. **Narrow Delta Re-Checks:** Dispatch **Tuned `codex / gpt-6.2-sol`** (`high` for narrow lower-risk deltas; `ultra` when touching high-risk `#642`, `#817`, security, authority, privacy, or schema) with the 5-tweak Daybreak-safe brief, falling back immediately to `codex / gpt-6.3-astra` on any Daybreak abort.
3. **Stage B Final Sign-Off (Mandatory):** Keep fresh independent **`codex / gpt-6.3-astra`** mandatory (`ultra` for release-blocking or high-risk security, authority, privacy, schema, `#642`, `#817`, or UI-a11y gates; `high` or `xhigh` for lower-risk follow-up verification; `high` permitted for pure docs/policy-only PRs), preserving every Codex-authored non-Codex independence rule and all stop rules unchanged.
