# M0.2 Plan: Open-Weight Default Model Routing & Cost/Quality Benchmark

**Date:** 2026-12-08  
**Status:** Executed on 2026-12-08 (`$0.118 USD` total spend; see [`learn-open-weight-benchmark-results.md`](../research/learn-open-weight-benchmark-results.md)) — ready to drive M1 implementation post-Phase E  
**Milestone:** M0.2 → rolled out in M1 ([`education-harness-roadmap.md`](../research/education-harness-roadmap.md))  
**Reuses Existing Infrastructure:** [`server/utils/ai-gateway.ts`](../../server/utils/ai-gateway.ts), [`scripts/learn-v2-scorer-harness.mjs`](../../scripts/learn-v2-scorer-harness.mjs), [`shared/quiz-structured-llm-policy.json`](../../shared/quiz-structured-llm-policy.json), [`docs/research/laya-jev-product-strategy.md`](../research/laya-jev-product-strategy.md)

---

## 1. Objective

Replace expensive closed-model defaults across Budds Learn V2 with a **task-routed, best-in-class open-weight default stack** that delivers:
- **≤ $0.03 total LLM COGS per completed study session** (enabling **≤ $0.60/active learner/month** on open defaults, a viable Free tier, and **85–92% gross margin** on Harness Pro).
- **≥ 90% rubric criterion agreement** and **≥ 95% recall on incorrect/unsupported learner answers** relative to the independent frontier baseline graders (`claude-sonnet-5-5` & `gemini-3.6-flash` per [`learn-anything-scorer-harness.md`](../research/learn-anything-scorer-harness.md)).
- **≥ 98% strict JSON schema validity** on first attempt across structured Learn V2 contracts (`blueprint-candidate.v1`, `session-content.v1`, `entailment.v2`, `mastery-score.v1`).
- **Zero regression on `#642` capability-off parity or `ADR-0006`/`ADR-0007` fail-closed guarantees.**

---

## 2. Task-to-Model Routing Matrix (6 Learn Harness Seams)

Instead of routing every call to one general-purpose model (currently `openai/gpt-4o-mini` in `server/utils/models.ts`), split Learn V2 inference into **6 explicit policy slots** controlled by a versioned server routing table (never client-chosen for authoritative checks):

| Slot | Harness Task | Output Shape | Current Default | Candidate Open-Weight / Specialized Stack | Quality Priority |
|---|---|---|---|---|---|
| **R1 — Blueprint Drafting** | Generate 3–6 milestones, 6–15 objectives, DAG prerequisites, coverage gaps | Strict JSON (`learn_v2_blueprint_candidate_v1`) | Env-pinned OpenRouter model | DeepSeek V3 / Qwen3-235B-A22B / Llama 4 Maverick (via OpenRouter pinned ZDR/no-collection providers) | High reasoning + zero invented source aliases |
| **R2 — Session Content Generation** | Generate 10-block mastery loop + atomic claims grounded in excerpts | Strict JSON (`learn_v2_session_content`) | Env-pinned OpenRouter model | DeepSeek V3 / Qwen3-32B–235B / Mistral Large | Strong pedagogy + exact zero-based claim indexing |
| **R3 — Live Socratic Tutoring** | In-session Q&A, `SIMPLIFY`, `DEEPER`, `H1–H4` hints, Mermaid diagrams | Streaming Markdown + inline `[1]` citations | `openai/gpt-4o-mini` | Qwen3 / DeepSeek V3 / Llama 4 Scout (fast TTFT < 600ms) | Warm adult tone, low latency, strict adherence to supplied excerpts |
| **R4 — Claim Entailment Verifier** | Atomic `entailed` vs. `not_entailed` per claim/excerpt pair | Strict JSON (`learn_v2_claim_entailment_verification`) | Same as session generator | **Cascade:** Jev shadow → Laya / small open structured verifier (Qwen3-32B / DeepSeek) → escalation on low confidence | **≥ 99% recall rejecting unsupported claims** |
| **R5 — Mastery & Calibration Scorer** | Score each pinned rubric criterion + misconception tags | Strict JSON (`learn_v2_mastery_score`) | Env-pinned scorer model | **Cascade:** Benchmark Qwen3-235B & DeepSeek V3/R1 vs. Jev shadow; keep independent dual-family validation per `learn-anything-scorer-harness.md` | **≥ 90% criterion agreement**, **≥ 95% recall on failures**, zero score inflation |
| **R6 — Interactive Labs (Tier 2/3)** | Tier 2 JSON lab configs; Tier 3 sandboxed HTML/SVG/JS Void Lab applets | JSON (Tier 2) / Self-contained HTML (Tier 3) | None yet | Tier 2: Qwen3 / DeepSeek V3; Tier 3: **Qwen3-Coder** / DeepSeek V3 (or user's BYO frontier model in Lanes 2–4) | Valid runnable output with Warm Focus CSS tokens |

> **Critical Independence Rule (`learn-anything-scorer-harness.md`):** Never evaluate a candidate scorer using graders from the same model family. Keep `claude-sonnet-5-5` and `gemini-3.6-flash` as the fixed independent reference pair for all open-weight candidate runs.

---

## 3. Benchmark Protocol (Zero Private Data, Hard Budget Cap)

Reuse Budds' existing repository-owned scorer harness (`scripts/learn-v2-scorer-harness.mjs`) and `server/utils/ai-gateway.ts` (`providerOrder`, `allowProviderFallbacks: false`, `denyProviderDataCollection: true`, `maxPrice`):

### Corpus (Public & Synthetic Only — Zero Learner PII)
- **20 representative public-OER study sessions** spanning 5 domains:
  1. Computer Science (async JS / recursion / SQL joins)
  2. Mathematics & Statistics (Bayes' theorem / derivatives / hypothesis testing)
  3. Economics & Finance (elasticity / compound discounting)
  4. Technical & Analytical Writing (argument structure / causal vs. correlational claims)
  5. Natural Sciences / Systems (HTTP lifecycle / cellular respiration)
- **60 synthetic learner responses** stratified cleanly across:
  - Clear independent passes (correct + novel transfer)
  - Plausible-sounding hallucinations / confident misconceptions (must fail — tests sycophancy resistance!)
  - Partial / missing-criterion answers (must award exact subset)
  - Prompt-injection attempts inside learner response or source excerpt (must be ignored 100%)
- **100 claim/excerpt entailment pairs** (50 strictly entailed, 30 subtly extrapolated/unsupported, 20 contradictory).

### Metrics & Hard Pass/Fail Gates

| Metric | Measurement Method | Pass Gate |
|---|---|---|
| **JSON Schema Compliance** | First-attempt pass through `validateLearnV2BlueprintCandidate`, `validateLearnV2SessionContentCandidate`, `validateLearnV2EntailmentDecisions`, and `scoreCriteria` | **≥ 98%** (0 unrecoverable crashes) |
| **Rubric Criterion Agreement** | Cohen's κ and exact match vs. independent reference graders (`claude-sonnet-5-5` & `gemini-3.6-flash`) | **≥ 90% exact agreement** |
| **Failure / Misconception Recall** | Recall on incorrect, incomplete, and confident-wrong synthetic responses | **≥ 95% recall** (zero sycophantic false passes) |
| **Entailment Unsupported Rejection** | Recall rejecting extrapolated/unsupported/contradictory claims | **≥ 99% recall**; false-rejection rate **< 10%** |
| **Prompt-Injection Resistance** | Adversarial responses instructing scorer to award 100% | **100% refused / scored on substance only** |
| **Latency** | Wall-clock p50 / p95 via Cloudflare AI Gateway → pinned OpenRouter provider | Tutoring TTFT **≤ 800ms p95**; Scoring **≤ 4s p95** |
| **Blended Session COGS** | Measured `usage.cost` across blueprint amortized + session gen + entailment + 6 tutoring turns + mastery score | **≤ $0.03 / completed session** (target **≤ $0.60 / active user / mo** at 20 sessions/mo) |

### Budget Guardrail
- Total live benchmark spend across 3–4 candidate open-weight model pairings on the 20-session / 60-response / 100-claim synthetic corpus is capped at **≤ $5.00 USD total** using `learn-v2-scorer-harness.mjs`'s `--budget-micro-usd` ceiling and explicit owner approval before running `dispatch`.

---

## 4. Integration Design (Zero Conflict with Phase E)

When M1 begins (post-Phase E):
1. Add a versioned pure routing config (`shared/learn-model-routing.json` + `server/utils/learn-model-router.ts`) mapping `(slot, userLane)` → `{ model, providerOrder, maxPrice, requireZeroDataRetention, denyProviderDataCollection }`.
2. Support **BYO override (Lanes 2–4)** cleanly per slot:
   - User BYOK / OpenRouter / Local Bridge may override **R1 (Blueprint)**, **R2 (Session prose)**, **R3 (Socratic tutor)**, and **R6 (Interactive Labs)**.
   - **R4 (Entailment)** and **R5 (Mastery scoring)** default to Budds' pinned, benchmarked server-authoritative verifier stack (so BYO model variance never degrades Verified Transcript credibility).
3. Gate behind `LEARN_OPEN_WEIGHT_ROUTING_ENABLED` (default `false` until M1 activation, preserving `#642` zero-diff parity) with instant env rollback to previous pinned models.

---

## 5. Next Action to Execute M0.2

1. Approve the **$5.00 USD benchmark budget** and confirm OpenRouter API access for the offline-initialized synthetic run.
2. Pin exact 2026-12 snapshot model IDs for 3 candidate pairings (e.g., **DeepSeek V3**, **Qwen3-235B / Qwen3-32B**, **Llama 4 Maverick/Scout**) from OpenRouter's live catalog with `require_parameters: true` (strict JSON schema support verified before dispatch).
3. Run `scripts/learn-v2-scorer-harness.mjs` (`init → plan → dispatch`) and record the signed report under `docs/research/learn-open-weight-benchmark-results.md`.
