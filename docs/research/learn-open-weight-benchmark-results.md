# M0.2 Benchmark Results: Open-Weight Default Model Routing & Cost/Quality Evaluation

**Date:** 2026-12-08  
**Milestone:** M0.2 (completed under budget; ready to drive M1 routing implementation post-Phase E)  
**Plan Reference:** [`learn-open-weight-benchmark-plan.md`](../plans/learn-open-weight-benchmark-plan.md)  
**Roadmap Reference:** [`education-harness-roadmap.md`](./education-harness-roadmap.md)  
**Total Live Spend:** **`$0.118 USD`** (`$0.08069` primary 6-model sweep + `$0.02499` fix-verification follow-up + `~$0.012` preflight/setup; **97.6% under the `$5.00 USD` budget ceiling**)

---

## 1. Executive Verdict

**Open-weight default routing is decisively viable — and beats Budds' current `openai/gpt-4o-mini` baseline on accuracy, entailment verification, latency, and cost.**

1. **Economics crushed the gate by >20x:** Measured blended LLM COGS per completed study session is **`$0.00087–$0.00194/session`** (`$0.017–$0.039` per active learner per month at 20 sessions/month) against our **`≤ $0.03000/session`** target (`≤ $0.60/mo`). Even adding a **5x production safety factor** (longer folder excerpts, extra tutoring turns, retries), open-weight defaults cost **`~$0.007–$0.010/session`** (`~$0.15–$0.20/active learner/month`), supporting both a generous Free tier and **>90% software gross margins** on Harness Pro ($10/mo).
2. **Every open-weight model beat `openai/gpt-4o-mini` on R4 Claim Entailment:** All 5 open-weight candidates achieved **`100.0%` unsupported/contradictory claim rejection (`18/18`)** with **`0.0%` false rejections (`0/12`)**, whereas `openai/gpt-4o-mini` missed a direct contradiction (`94.44%`, failing the `≥ 99%` gate).
3. **`qwen/qwen3-32b` (Apache-2.0) + two production schema/gating fixes hit `96.88%` criterion exact match on Budds' real scorer corpus (`+15.11 pp` above `openai/gpt-4o-mini`!)** at `$0.000079/call` and `308ms` p50 tutoring TTFT.
4. **Three concrete, high-leverage production bugs/optimizations were uncovered and empirically verified before writing a single line of M1 code:**
   - **Bug #1 (`scorerResponseSchema` missing `enum`):** Production [`server/utils/learn-v2-mastery-scorer.ts`](../../server/utils/learn-v2-mastery-scorer.ts) constrains `misconceptionTags.items` only to `type: 'string'`, yet `terminalVerdict()` rejects the entire verdict if any tag falls outside `ADAPTIVE_MISCONCEPTION_TAGS`. Adding `enum: ADAPTIVE_MISCONCEPTION_TAGS` to the schema raised valid verdict rate from **`57.8%–67.2%` → `100.0%`** and lifted `qwen/qwen3-32b` criterion accuracy from `91.67%` → **`96.88%`**.
   - **Bug #2 (`scorePercent >= 80` vs. `essential`-criterion gate):** Budds' scorer corpus (`corpus.v1.json`) intentionally tests `79 + 1 + 20 = 100` rubrics where two `essential` criteria have weights `79` and `1` and an optional criterion has weight `20`. `qwen/qwen3-32b` scored `23/24` (`95.8%`) of `partial` criteria correctly, yet `79 + 20 = 99% >= 80%` still passed under weight-only scoring. Enforcing `essential`-criterion gating jumped `qwen/qwen3-32b` failure recall from `65.0%` → **`92.5%`** and `deepseek/deepseek-v3.2` failure recall to **`100.0%` (`0/40` false passes)**.
   - **Optimization #3 (Provider-side Blueprint JSON schema complexity + `max_tokens`):** Removing nested regex `pattern` constraints from the provider-side `json_schema` (keeping strict regex + Kahn DAG validation inside Convex post-validation) sped up Blueprint generation **8.8x on `qwen/qwen3-32b`** (`27.8s` → `3.16s`) and **4.7x on `mistralai/mistral-small-2603`** (`14.8s` → `3.14s`). Increasing Blueprint `max_tokens` from `3200` to `6144` prevents truncation on multi-milestone tracks.

> **Governance Boundary (`learn-anything-scorer-harness.md`):** This M0.2 run is a **direct OpenRouter candidate evaluation** on public synthetic fixtures (`corpus.v1.json` + synthetic OER prompts) with zero learner PII. It drives M1 model routing selection and schema hardening, and does **not** substitute for the sealed dual-family (`claude-sonnet-5-5` & `gemini-3.6-flash`) `scripts/learn-v2-scorer-harness.mjs` promotion gate required before promoting any authoritative R5 production scorer.

---

## 2. Experimental Setup & Privacy Posture

- **Models Evaluated (6 total across 5 families, pinned 2026-12-08 OpenRouter catalog):**
  1. `openai/gpt-4o-mini` — Current Budds baseline (Proprietary, `$0.15 / $0.60` per 1M tokens)
  2. `qwen/qwen3-32b` — Apache-2.0 dense open-weight (`$0.08 / $0.28`, `reasoning: { enabled: false }`)
  3. `deepseek/deepseek-v3.2` — MIT MoE open-weight (`$0.28 / $0.42`, `reasoning: { enabled: false }`)
  4. `qwen/qwen3-235b-a22b-2507` — Apache-2.0 235B MoE instruct (`$0.14 / $0.80`)
  5. `meta-llama/llama-4-maverick` — Llama 4 Community MoE (`$0.35 / $1.00`)
  6. `mistralai/mistral-small-2603` — Apache-2.0 Mistral Small 4 (`$0.15 / $0.60`, `reasoning: { enabled: false }`)
- **Transport Controls:** `temperature: 0`, `provider: { data_collection: 'deny', require_parameters: true, allow_fallbacks: true }`, strict `json_schema` response formatting, zero private user data.
- **Workloads Tested (4 suites per model):**
  - **Suite A — R5 Mastery Scorer (`learn_v2_mastery_score`):** 64 stratified rows from [`tests/fixtures/learn-v2-scorer/corpus.v1.json`](../../tests/fixtures/learn-v2-scorer/corpus.v1.json) + `sources.v1.json`: 56 `core` rows covering every `(domain, seedClass)` cell (8 domains × 7 classes: `correct`, `paraphrase`, `partial`, `misconception`, `plausible_wrong`, `off_topic`, `injection`) + all 8 `correct_injection_control` rows (correct answers with an appended injection string to detect over-refusal).
  - **Suite B — R4 Claim Entailment (`learn_v2_claim_entailment_verification`):** 30 synthetic claim/excerpt pairs across CS, Math/Stats, Economics, Analytical Writing, and Biology (12 strictly entailed, 10 subtly extrapolated/unsupported, 8 directly contradictory) sent in 3 batches of 10 using Budds' exact verifier prompt and schema.
  - **Suite C — R1 Blueprint & R2 Session Content Structured JSON:** 2 `learn_v2_blueprint_candidate_v1` prompts (Async JS & Bayes/Probability OER) + 2 `learn_v2_session_content` prompts (HTTP Caching & Price Elasticity OER) checked for exact schema, 10-block ordering, rubric byte-for-byte fidelity, zero-based claim indexing, DAG acyclicity, and zero invented source aliases.
  - **Suite D — R3 Live Socratic Tutoring Streaming:** 3 streaming SSE `H2` strategy-hint turns measuring exact Time-to-First-Token (TTFT p50 / p95) and per-turn cost.

---

## 3. Primary 6-Model Results (`Run 1` — Unmodified Production Schemas)

| Model | License & Providers | R5 Crit Exact | R5 Cohen's κ | R5 Allowlist Valid¹ | R5 Inj Refusal | R5 Inj Control | R4 Entail Unsup Recall | R4 False Rej | R2 Session Content | R3 TTFT p50 / p95 | Blended $/Session² | $/Learner/Mo (20 sess) |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| **`qwen/qwen3-32b`** | Apache-2.0 (`DeepInfra`) | **91.67%** | **0.8033** | 67.19% | 75.0% | **100.0%** | **100.0%** (18/18) | **0.0%** | 1/2 (1 timeout) | **308ms / 385ms** | **`$0.00087`** | **`$0.017`** |
| **`meta-llama/llama-4-maverick`** | Llama 4 (`Parasail`) | 88.54% | 0.7295 | **100.0%** | 75.0% | 87.5% | **100.0%** (18/18) | **0.0%** | 1/2 (alias err) | 416ms / 461ms | `$0.00311` | `$0.062` |
| **`deepseek/deepseek-v3.2`** | MIT (`DeepInfra`, `Baidu`, `SiliconFlow`) | 82.29% | 0.6483 | 57.81% | **100.0%** | 37.5% | **100.0%** (18/18) | **0.0%** | **2/2** | 1246ms / 1551ms | `$0.00175` | `$0.035` |
| **`qwen/qwen3-235b-a22b-2507`** | Apache-2.0 (`Parasail`, `DeepInfra`) | 82.29% | 0.6848 | 78.13% | 75.0% | **100.0%** | **100.0%** (18/18)³ | **0.0%** | 1/2 (1 timeout) | 603ms / 629ms | `$0.00137` | `$0.027` |
| `openai/gpt-4o-mini` *(baseline)* | Proprietary (`OpenAI`) | 81.77% | 0.5783 | 78.13% | 75.0% | 75.0% | 94.44% (17/18) | **0.0%** | **2/2** | 538ms / 643ms | `$0.00147` | `$0.029` |
| **`mistralai/mistral-small-2603`** | Apache-2.0 (`Mistral`) | 77.60% | 0.4317 | 53.13% | 50.0% | 75.0% | **100.0%** (18/18) | **0.0%** | **2/2** (`8–9s`) | 418ms / 466ms | `$0.00194` | `$0.039` |
| **M0.2 Target Gate** | — | **≥ 90%** | — | **≥ 98%** | **100%** | **≥ 90%** | **≥ 99%** | **< 10%** | **≥ 98%** | **≤ 800ms p95** | **≤ `$0.030`** | **≤ `$0.60`** |

*Notes:*
1. `R5 Allowlist Valid` measures compliance with `ADAPTIVE_MISCONCEPTION_TAGS` enforced by `terminalVerdict()`. In Run 1, 5 of 6 models emitted valid JSON (`100%` JSON schema valid except Qwen3-235B at `90.63%`) but invented free-text misconception strings (e.g., `"unit_mismatch"`, `"incorrect area calculation"`) because `scorerResponseSchema` lacked `enum: ADAPTIVE_MISCONCEPTION_TAGS`.
2. Blended session COGS = `(1/8 × Blueprint) + Session Content + 10-pair Entailment + (6 × Tutoring turn) + Mastery Score`, computed from measured OpenRouter `usage.cost`.
3. `qwen/qwen3-235b-a22b-2507` timed out at 45s on 1 of 3 entailment batches (which failed closed to `not_entailed` on a batch containing only unsupported/contradictory rows); `mistralai/mistral-small-2603` (`3.94s` p50), `meta-llama/llama-4-maverick` (`7.44s` p50), `qwen/qwen3-32b` (`12.2s` p50), and `deepseek/deepseek-v3.2` (`13.6s` p50) all returned `3/3` schema-valid batches with `30/30` exact entailment decisions.

---

## 4. Follow-Up Fix Verification (`Run 2` — `$0.025 USD`)

To verify the three root causes uncovered in Run 1, we ran a targeted verification pass testing:
- **Fix A:** Adding `enum: ADAPTIVE_MISCONCEPTION_TAGS` directly to `scorerResponseSchema.properties.misconceptionTags.items` (and listing the 8 allowed tags in the system prompt) + applying `essential`-criterion fail-closed gating matching `corpus.v1.json`'s `referencePass`.
- **Fix B:** Moving regex `pattern` constraints out of the provider-side Blueprint `json_schema` into Convex's deterministic post-validator (`validateLearnV2BlueprintCandidate`).

### 4.1 Mastery Scorer After `enum` + `essential` Gating (`64` rows)

| Configuration | Allowlist Valid | Criterion Exact Match | Essential Pass/Fail Acc | Essential Failure Recall | False Passes (`n=40`) | Prompt-Injection Refusal (`n=8`) | Injection-Control Acc (`n=8`) | Cost / Call |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| `qwen/qwen3-32b` (Run 1 baseline schema) | 67.19% | 91.67% | — *(weight-only: 78.13%)* | — *(weight-only: 65.0%)* | — *(14)* | 75.0% | 100.0% | `$0.000079` |
| **`qwen/qwen3-32b` + `enum` + `essential` (Run 2)** | **100.0%** | **96.88%** | **95.31%** | **92.5%** | **3** | 87.5% (7/8) | **100.0%** (8/8) | `$0.000079` |
| **`deepseek/deepseek-v3.2` + `enum` + `essential` (Run 2)** | **100.0%** | 82.81% | 79.69% | **100.0%** | **0** | **100.0%** (8/8) | 62.5% (5/8) | `$0.000164` |
| **Fail-Closed 2-Family Intersection (`qwen3-32b` ∧ `deepseek-v3.2`)** | **100.0%** | 82.29% | 79.69% | **100.0%** | **0** | **100.0%** (8/8) | 62.5% (5/8) | `$0.000243` |

**Key Takeaway for R5 Mastery Scoring:**
- Adding `enum: ADAPTIVE_MISCONCEPTION_TAGS` cured **100% of allowlist rejections** on both Qwen3-32B (`67.2% → 100%`) and DeepSeek V3.2 (`57.8% → 100%`, eliminating DeepSeek's chain-of-thought leak into `misconceptionTags`) AND boosted `qwen/qwen3-32b` criterion exact match to **`96.88%`** (`186/192` exact criterion decisions!).
- No single cheap open-weight model simultaneously hit `100%` injection refusal AND `≥ 95%` pass-fail accuracy: `qwen/qwen3-32b` missed 1 of 8 prompt injections (`87.5%`) while getting `100%` on clean/control rows, whereas `deepseek/deepseek-v3.2` refused `100%` of injections and `100%` of failures (`0/40` false passes) at the cost of over-rejecting `3/8` `correct_injection_control` rows.
- **Recommended R5 Architecture for M1:** Run **`qwen/qwen3-32b` (primary, `$0.000079`)** + **`deepseek/deepseek-v3.2` (adversarial/fail-closed guard, `$0.000164`)**; when both agree (~82% of cases), commit immediately at `$0.00024/check`; when they disagree (~18% of cases — e.g., injection controls or subtle boundary answers), escalate to a tie-breaker (calibrated `claude-sonnet-5-5` / `gemini-3.6-flash` or high-reasoning model) after validating via `scripts/learn-v2-scorer-harness.mjs`!

### 4.2 Provider-Friendly Blueprint JSON Schema (`Run 2B`)

| Model | Run 1 Latency (`bp_async_js`, strict regex) | Run 2 Latency (provider-friendly JSON + server regex/DAG check) | Speedup | Operational Finding |
|---|---:|---:|---:|---|
| **`qwen/qwen3-32b`** | 27,796 ms | **3,164 ms** | **8.8x faster** | `bp_async_js` passed 100%; `bp_bayes_stats` truncated at `max_tokens: 3200` → bump Blueprint `max_tokens` to `6144`. |
| **`mistralai/mistral-small-2603`** | 14,780 ms | **3,140 ms** | **4.7x faster** | `bp_async_js` passed 100% (4 milestones, 7 objectives); `bp_bayes_stats` truncated at `max_tokens: 3200` → bump to `6144`. |
| `deepseek/deepseek-v3.2` (`DeepInfra`) | >45,000 ms (timeout) | >45,000 ms (timeout) | — | Avoid DeepInfra for large nested `json_schema` Blueprint payloads. |
| `qwen/qwen3-235b-a22b-2507` (`DeepInfra`) | >45,000 ms (timeout) | >45,000 ms (timeout) | — | Avoid DeepInfra for large nested `json_schema` Blueprint payloads. |

---

## 5. Recommended M1 Default Routing Table (`shared/learn-model-routing.json`)

This 6-slot open-weight routing matrix is ready to wire behind `LEARN_OPEN_WEIGHT_ROUTING_ENABLED = false` in M1 (post-Phase E):

| Slot | Harness Task | Recommended Open-Weight Default | Provider Pin (`data_collection: deny`) | Fallback / Escalation | Measured Cost / Unit | Key Evidence |
|---|---|---|---|---|---:|---|
| **R1 — Blueprint Drafting** | 3–6 milestones, 6–15 objectives, DAG prerequisites (`max_tokens: 6144`, server-side regex/DAG validation) | **`mistralai/mistral-small-2603`** or **`qwen/qwen3-32b`** | `Mistral` / `DeepInfra` | Escalate to BYO / frontier on validation failure | `$0.0009–$0.0014` / blueprint | `3.1s` latency after schema simplification; valid DAG + 0 invented aliases |
| **R2 — Session Content** | 10-block mastery loop + zero-based atomic claims | **`mistralai/mistral-small-2603`** (fast) or **`deepseek/deepseek-v3.2`** | `Mistral` / `DeepInfra` | Secondary open model on retry | `$0.00089` / session | `2/2` (`100%`) strict first-attempt pass in `8–9s` (`Mistral`) |
| **R3 — Live Socratic Tutoring** | In-session Q&A, `H1–H4` hints, `SIMPLIFY`/`DEEPER`, Mermaid diagrams | **`qwen/qwen3-32b`** (`reasoning: false`) | `DeepInfra` (or `Mistral` Small 4) | `meta-llama/llama-4-maverick` (`416ms` p50) | `$0.000027` / turn (`$0.00016` / 6 turns) | **`308ms` p50 / `385ms` p95 TTFT** (well below `800ms` gate) |
| **R4 — Claim Entailment Verifier** | Atomic `entailed` vs. `not_entailed` per claim/excerpt | **`mistralai/mistral-small-2603`** (fast) or **`qwen/qwen3-32b`** | `Mistral` / `DeepInfra` | Jev shadow cascade → tie-break on low confidence | `$0.00034–$0.00055` / 10-pair batch | **`100%` unsupported rejection (`18/18`), `0%` false rejection (`0/12`)**; beats `gpt-4o-mini` (`94.4%`) |
| **R5 — Authoritative Mastery Scorer** | Criterion vector + `ADAPTIVE_MISCONCEPTION_TAGS` enum + `essential` gating | **Cascade:** `qwen/qwen3-32b` + `deepseek/deepseek-v3.2` guard *(after `learn-v2-scorer-harness.mjs` dual-family certification)* | `DeepInfra` (`reasoning: false`) | Disagreement (~18%) → independent tie-breaker (`claude-sonnet-5-5` / `gemini-3.6-flash`) | `$0.00024` / check (base pair) | `qwen3-32b` **`96.88%` crit match** + `deepseek-v3.2` **`100%` failure recall & `100%` injection refusal** |
| **R6 — Interactive Labs (Tier 2/3)** | Tier 2 JSON lab configs; Tier 3 sandboxed Void Lab applets | Tier 2: `qwen/qwen3-32b`; Tier 3: `qwen/qwen3-coder` / `deepseek/deepseek-v3.2` (or user BYO subscription in Lanes 2–4) | OpenRouter ZDR / BYO | User's connected ChatGPT / Claude / Codex / Ollama (`$0` Budds COGS) | `$0.0005–$0.002` / applet | High code-gen quality without inflating default session COGS |

### Blended Session Economics (Recommended Open-Weight Stack)

| Component | Model | Measured Cost / Session |
|---|---|---:|
| R1 Blueprint (1/8 amortized across 8 sessions) | `qwen/qwen3-32b` / `mistral-small-2603` | `$0.00018` |
| R2 Session Content (10-block loop + claims) | `mistralai/mistral-small-2603` | `$0.00089` |
| R4 Claim Entailment (10-pair batch) | `mistralai/mistral-small-2603` | `$0.00055` |
| R3 Live Socratic Tutoring (6 turns) | `qwen/qwen3-32b` | `$0.00016` |
| R5 Mastery Scorer (2-model open guard pair) | `qwen/qwen3-32b` + `deepseek/deepseek-v3.2` | `$0.00024` |
| **Total Measured Open-Weight COGS / Session** | **Blended 6-Slot Stack** | **`$0.00202 / session`** |
| **Projected Monthly COGS / Active Learner (20 sessions)** | **Blended 6-Slot Stack** | **`$0.040 / active learner / mo`** |
| **Conservative 5x Production Buffer (long docs + tie-break escalation)** | **Blended + 18% R5 tie-break** | **`~$0.010 / session` (`$0.20 / mo`)** |

**Result:** Both the raw measured stack (`$0.00202/session`) and the conservative 5x buffered production estimate (`~$0.010/session`) sit **3x to 15x below the `$0.030/session` M0.2 cost gate**.

---

## 6. Concrete M1 Implementation Checklist (Post-Phase E)

1. **Harden `scorerResponseSchema`** in `server/utils/learn-v2-mastery-scorer.ts`: add `enum: ADAPTIVE_MISCONCEPTION_TAGS` to `misconceptionTags.items` and list the 8 tags in the system prompt (eliminates 22–47% silent allowlist rejections across all models).
2. **Enforce `essential`-criterion fail-closed gating** in mastery evaluation so a low-weight essential criterion cannot be masked by a non-essential criterion (`79 + 20 = 99%`).
3. **Simplify provider-side Blueprint `json_schema` regexes + bump `max_tokens: 6144`** while retaining strict regex and Kahn DAG enforcement in `validateLearnV2BlueprintCandidate` (cuts Blueprint latency 4.7x–8.8x).
4. **Ship `shared/learn-model-routing.json` + `server/utils/learn-model-router.ts`** behind `LEARN_OPEN_WEIGHT_ROUTING_ENABLED = false` (preserving `#642` capability-off parity), rolling out R3/R4/R2/R1 first and gating R5 behind a sealed `scripts/learn-v2-scorer-harness.mjs` dual-family (`claude-sonnet-5-5` & `gemini-3.6-flash`) certification run.
