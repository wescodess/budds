# M0.3 Spec: Budds Harness MCP Server & Open-Source Local ACP Bridge (`budds-bridge`)

**Date:** 2026-12-08 (Frozen 2026-12-14)  
**Status:** Frozen Contract v1 (`budds.harness-mcp.v1`) — pure TypeScript/Zod v4 schema (`shared/learn-m3-harness-mcp.ts`) and 4-lane conformance fixture suite (`tests/fixtures/learn-m3-harness-conformance.ts`); zero runtime, schema, or route mutations in the freeze slice  
**Milestone:** M0.3 → implemented in M3 ([`education-harness-roadmap.md`](../research/education-harness-roadmap.md))  
**Governing Constraints:** `ADR-0005`, `ADR-0006`, `ADR-0007`, `ADR-0009`, `ADR-0010`, `ADR-0012`, `ADR-0013`, Learn Standards `#1`, `#12`, `#20` ([`learn-standards.md`](../agents/learn-standards.md))

---

## 1. Architectural Goal

Expose **one authoritative, server-enforced Budds Harness MCP Tool Surface (`budds.harness-mcp.v1`)** backed by Convex Learn V2 so learners can use **their existing AI subscriptions and local models** across two complementary connectors without weakening Budds' evidence, privacy, or mastery invariants:

1. **Lane 3 — Budds Remote MCP Server (`https://mcp.budds.app/v1`):** Zero-install OAuth HTTPS MCP endpoint hosted by Budds (Cloudflare Worker / Nitro route → Convex) for **ChatGPT (Apps/Connectors)** and **Claude (Remote MCP Connectors / Claude Desktop)** — works on web, iOS, Android, and Chromebooks with `$0` LLM COGS to Budds.
2. **Lane 2 — `budds-bridge` (Open-Source Local Companion / ACP Bridge, T3 Code Pattern):** Lightweight MIT-licensed desktop/CLI daemon running on the learner's own machine that spawns locally authenticated CLI/ACP agents (`codex`, `claude`, `gemini`, `opencode`, `cursor`, `ollama`), injects Budds MCP tools into them, syncs live with Budds' Warm Focus UI via Convex, and optionally executes local code-lab checks.

```text
                    +---------------------------------------------------+
                    |           Budds Cloud (Private SaaS)              |
                    |  Convex Learn V2 (Authoritative State & Scoring)  |
                    |  Evidence Vault (Folders + OER T0/T1) · FSRS-7    |
                    +-------------------------+-------------------------+
                                              |
                             Versioned HTTPS + OAuth API
                               (`budds.harness-mcp.v1`)
                                              |
               +------------------------------+------------------------------+
               |                                                             |
               v                                                             v
+----------------------------------+                         +-----------------------------------+
| Lane 3: Remote MCP Server        |                         | Lane 2: `budds-bridge` (MIT Repo) |
| https://mcp.budds.app/v1         |                         | Local Daemon / Desktop Companion  |
| - ChatGPT Web/App Connectors     |                         | - Spawns local ACP / CLI agents   |
| - Claude Web/Desktop Connectors  |                         |   (codex, claude, gemini, ollama) |
| - Zero install, mobile-ready     |                         | - Injects local Budds MCP server  |
| - $0 Budds LLM COGS              |                         | - Optional local code-lab runner  |
+----------------------------------+                         | - Live-synced to Budds Web UI     |
                                                             +-----------------------------------+
```

---

## 2. Repository Boundary Decision: **Separate Public MIT Repository**

**Decision:** Place the open-source local companion, MCP stdio proxy, ACP adapter layer, and public Learning Track JSON schema in a **separate public MIT-licensed repository (`wescodess/budds-bridge`)**, NOT inside the private `wescodess/budds` SaaS monorepo.

### Why a separate repo is strictly better
1. **Clean Commercial vs. Open-Source IP Boundary:** `wescodess/budds` is `"private": true` with no open-source license and contains proprietary Convex schemas, billing/entitlements, Audio Overview workers, and internal research/governance records. A separate public repo eliminates accidental leakage or dual-licensing ambiguity.
2. **Zero CI & Parity-Gate Friction:** `wescodess/budds` enforces 5,200+ tests and a 900s `#642` capability-off parity suite. `wescodess/budds-bridge` stays a lean TypeScript/Node package with <10s CI, direct `npm` (`npx budds-bridge`) releases, and clean external contributor ergonomics.
3. **Forced Contract Discipline:** Separating the repos guarantees `budds-bridge` depends *only* on the public, versioned, OAuth-scoped `budds.harness-mcp.v1` contract—never on internal Convex table layouts, private IDs, or server secrets.
4. **Distribution Wedge (T3 Code Playbook):** A standalone MIT repo (`budds-bridge`) earns developer trust, GitHub stars, and third-party ACP/provider adapters while funneling users to the commercial Budds Cloud Harness (`Free / Harness Pro $10 / Studio $22`).

### What lives where

| Repository | License & Visibility | Owns |
|---|---|---|
| `wescodess/budds` | Private (Commercial SaaS) | Convex Learn V2 authority, Remote MCP HTTP endpoint (`mcp.budds.app`), OAuth 2.1 + PKCE token issuance, Evidence Vault/OER, Rubric Scorer, FSRS-7 Scheduler, Warm Focus Web/Mobile UI, Audio Overview Studio, Billing |
| `wescodess/budds-bridge` | Public (MIT) | `budds-bridge` CLI (`npx budds-bridge`), optional Electron/Tauri thin desktop wrapper, ACP (Agent Client Protocol) provider drivers (`codex`, `claude`, `gemini`, `opencode`, `ollama`), local MCP stdio-to-HTTPS bridge, opt-in local code-lab test runner, public Learning Track JSON schema (`budds.track.v1`) |

---

## 3. Non-Negotiable Security, Privacy & Pedagogical Invariants

Every tool in `budds.harness-mcp.v1` MUST obey these hard server-side rules:

1. **Learn Standard #20 (No Answer-Key or Rubric Leakage):** External AI clients (ChatGPT, Claude, local CLI agents) are treated as **untrusted presentation/tutoring peers**. MCP responses MUST NEVER include answer keys, rubric criterion weights, scoring thresholds, hidden delayed-check item pools, or internal mastery formulas.
2. **Server-Authoritative Mastery & State (`ADR-0006`):** An external agent can *deliver* teaching, hints, and practice prompts, and *submit* learner answers—it can NEVER directly set `independent`, `retained`, FSRS-7 stability, or override schedule feasibility.
3. **Honest Assistance Attribution:** When an external tutor delivers a hint (`H1–H4`) or solution reveal, it invokes `budds_record_hint` before returning help. Even if an external agent fails to call `budds_record_hint`, **held-out delayed checks (`test-only` / `retained_review`) run inside Budds' authoritative sealed assessment boundary** so an external chat cannot forge `Retained` mastery.
4. **Tiered Provenance (`ADR-0009`):** `budds_get_session_context` returns only rights-permitted (`rightsStatus: 'permitted'`) `T0`/`T1` excerpts with opaque source aliases. Unverified external model explanations are always classified as `T2` (exploratory / not source-checked) and cannot satisfy `T0` mastery requirements.
5. **Learner Isolation & Scoping (Learn Standard #12):** OAuth tokens are strictly scoped to the authenticated learner (`userId`), revocable per client device, with short-lived access tokens + rotating refresh tokens. No cross-learner data is ever reachable.
6. **Capability-Off Parity (Learn Standard #1):** All MCP HTTP routes sit behind an explicit `LEARN_HARNESS_MCP_ENABLED` flag; when off, routes fail closed (`404`/`503`) with zero writes and zero impact on ordinary Budds paths.

---

## 4. The Shared MCP Tool Contract (`budds.harness-mcp.v1`)

Eight minimal, composable tools cover the entire Personal University daily loop:

| Tool Name | Mode | Idempotent | Purpose | Never Returns |
|---|---|---|---|---|
| `budds_start_day` | Read | Yes | Returns today's energy-aware briefing: active/maintenance subjects, overdue FSRS-7 reviews, priority next session, and 15-min Minimum Day option. | Private rubrics, raw folder secrets, other learners' data |
| `budds_get_session_context` | Read / Admit | Yes (`idempotencyKey`) | Admits or resumes a ready `studySession`, returning objective capability, permitted `T0`/`T1` source excerpts (with citation aliases), current phase, prior learner draft, and bounded Learner Brief (Knowledge/Support summary + explicit preferences). | Answer keys, rubric criteria/weights, hidden delayed-check prompts |
| `budds_record_hint` | Write | Yes (`idempotencyKey`) | Records assistance tier (`H1_question`, `H2_strategy`, `H3_partial_example`, `H4_worked_solution`) against the pinned `sessionRevision`. Returns updated `sessionRevision` and whether attempt remains `guided`. | Private rubric |
| `budds_submit_attempt` | Write + Score | Yes (`idempotencyKey`) | Submits the learner's response + self-rated confidence (`1–5`) against pinned revisions. Triggers Convex server-side scoring and returns **disclosure-permitted feedback only** (`#373`), updated mastery rung, misconception tags, and next FSRS-7 review date. | Raw rubric weights, internal model probabilities |
| `budds_log_misconception` | Write | Yes (`idempotencyKey`) | Appends a structured tutoring observation (`conceptId`, `pattern`, `triggerContext`) to the learner's Misconception Register (advisory support layer only; cannot mutate Knowledge/Mastery). | — |
| `budds_save_session_draft` | Write | Yes (`idempotencyKey`) | Saves partial progress (`phase`, draft text, self-reported/elapsed minutes) for clean `END SESSION` handoff to Budds Web/Mobile. | — |
| `budds_manage_subject` | Write | Yes (`idempotencyKey`) | Proposes or confirms explicit learner-approved subject changes (`enroll_proposal`, `pause`, `resume`, `maintenance`, `archive`, `set_priority`) with feasibility impact preview across all active subjects. Never silently mutates without confirmation token. | — |
| `budds_reflow_week` | Read / Write | Yes (`idempotencyKey`) | `mode: 'preview'` computes deterministic missed-session reflow / availability diff across active subjects; `mode: 'accept'` commits the approved preview revision and updates calendar projections. | — |

### Example Safety Flow: High-Stakes / Delayed Retained Check
When `budds_start_day` detects a **test-only delayed retention check** (`retained_review` / Phase E Mastery Ladder audit slot):
- `budds_start_day` sets `hasHighStakesSealedCheck: true` and `sealedInAppPreferredSignal: { required: true, reason, sealedDeepLinkUrl }` pointing to a validated `https://budds.app/app/learn/today` deep link.
- `budds_get_session_context` marks `assessmentMode: 'sealed_in_app_preferred'`, sets `externalHintDeliveryAllowed: false`, and returns the direct deep link (`https://budds.app/app/learn/today`) for distraction-free, unassisted completion inside Budds' Session Void—preventing an external chat model from accidentally giving unrecorded hints during a delayed transfer proof.
- `budds_record_hint` fails closed (`sealed_assessment_in_app_required`) for any session in `sealed_in_app_preferred` mode, refusing external hint delivery.

### Frozen Contract v1 (`budds.harness-mcp.v1`) Schema & Security Invariants

The executable source of truth for `budds.harness-mcp.v1` is `shared/learn-m3-harness-mcp.ts` (pure TypeScript + Zod v4, zero Convex/Nitro imports, zero side effects). Every lane implementation MUST pass the shared conformance harness in `tests/fixtures/learn-m3-harness-conformance.ts`:

1. **Strict Wire Schemas (`.strict()`):** Every request and response schema for all 8 tools uses `.strict()`. Unknown keys are rejected fail-closed at both input and output boundaries.
2. **Caller-Identity Prohibition (Learn Standard `#12`):** Tool inputs MUST NEVER accept caller-supplied identity fields (`userId`, `ownerId`, `tokenIdentifier`, `ownerUserId`, `actorUserId`, `callerUserId`, `subjectUserId`, `accountId`, `clerkUserId`, `learnerId`, `subjectOwnerId`, `actorId`, and snake_case/kebab-case variants) at root or nested levels. Authenticated learner identity is derived solely from the server-verified session/OAuth token.
3. **Structural `#20` Isolation & Canary Non-Leak:** Tool outputs are validated against strict allowlist schemas AND recursive key/content scanning that rejects all forbidden fields (`assessmentContract`, `assessmentRubricSnapshot`, `rubricCriteria`, `rubricSnapshot`, `answerKey`, `expectedAnswer`, `gradingCriteria`, `scorerNotes`, `heldOutPrompt`, `heldOutItem`, `heldOutItems`, `scoringPrompt`, `passThreshold`, `criterionWeights`, `internalModelProbabilities`, `rawFolderSecret`, and sibling rubric/provider metadata) across nested objects, JSON-encoded/escaped strings, unquoted `key: value`/`key=value` snippets, and cross-field concatenations.
4. **Provenance & `T2` Non-Mastery Boundary (`ADR-0009`):** `budds_get_session_context` returns only rights-permitted (`rightsStatus: 'permitted'`) `T0`/`T1` source excerpts with opaque citation aliases (`src_*`). Any `T2` exploratory scaffold MUST carry `provenanceLabel: 'not source-checked'`, `awardsMastery: false`, and `countsAsT0Evidence: false`. In `budds_submit_attempt`, any non-`T0` provenance (`T1` or `T2`) or `guided` attempt mode strictly forces `awardsMastery: false` and can never satisfy `T0` mastery.
5. **Idempotency & Revision Pinning Discipline:** Every mutating call (`budds_record_hint`, `budds_submit_attempt`, `budds_log_misconception`, `budds_save_session_draft`, `budds_manage_subject`, and `budds_reflow_week` with `mode: 'accept'`) requires a valid `idempotencyKey`. Exact replay returns the cached result with `idempotentReplay: true`; reusing the same `idempotencyKey` with a different payload fails closed (`idempotency_key_conflict`). Session mutations pin `expectedSessionRevision` (and `expectedAssessmentRevision` on `budds_submit_attempt`) and reject stale revisions (`revision_conflict`).
6. **Two-Step Confirmation Token for `budds_manage_subject`:**
   - `stage: 'propose'` performs zero mutations (`mutated: false`), computes the cross-subject feasibility preview, and mints an opaque, time-bounded `confirmationToken` (`cnf_*`) plus `expiresAt`.
   - `stage: 'confirm'` MUST supply the non-empty `confirmationToken` matching the proposal's action/target before `expiresAt`. Missing, mismatched, or expired tokens fail closed (`confirmation_token_required`, `confirmation_token_invalid`, `confirmation_token_expired`) — `budds_manage_subject` NEVER silently mutates.
7. **Deterministic Preview-Pinning for `budds_reflow_week`:**
   - `mode: 'preview'` returns the deterministic reflow diff and `previewRevision` with `committed: false` and `calendarProjectionUpdated: false`.
   - `mode: 'accept'` requires both `idempotencyKey` and the exact `previewRevision`, failing closed (`preview_revision_mismatch`) if the schedule moved since preview.
8. **Scoped `localLabSummary` on `budds_submit_attempt` (`budds_bridge` only):**
   - Lane 2 (`budds_bridge`) may attach an optional signed `localLabSummary` containing strictly bounded runner metadata (`runner`, `passedCount`, `failedCount`, `stdoutSha256`, `diffStats`, `signature`, `signedAt`) with zero raw source files or environment dumps. Non-bridge lanes reject `localLabSummary` (`local_lab_lane_unsupported`).
9. **Advisory-Only Misconception Logging:** `budds_log_misconception` writes strictly to Layer 2 (`layer: 'support_advisory'`) and always returns `awardsMastery: false` and `mutatesKnowledgeLayer: false`.

### 4-Lane Parity Contract (`BUDDS_HARNESS_LANES`)

All four Budds Harness lanes expose the exact same `budds.harness-mcp.v1` tool surface, strict request/response schemas, security invariants, and Convex mastery authority:

| Lane Key | Lane | Surface | Authoritative State & Scoring |
|---|---|---|---|
| `web_open_weight` | Lane 1 | Budds Cloud open-weight default | Convex Learn V2 |
| `budds_bridge` | Lane 2 | Open-source MIT local companion / ACP bridge (`wescodess/budds-bridge`) | Convex Learn V2 |
| `remote_mcp` | Lane 3 | Hosted Remote HTTPS MCP (`https://mcp.budds.app/v1`) for ChatGPT & Claude | Convex Learn V2 |
| `byok_openrouter` | Lane 4 | BYOK / OpenRouter OAuth PKCE | Convex Learn V2 |

Every future lane implementation plugs directly into `runFourLaneHarnessConformanceSuite(adapters)` (`tests/fixtures/learn-m3-harness-conformance.ts`) to prove 4-lane contract equivalence before launch.

---

## 5. `budds-bridge` Local Companion Architecture (Lane 2 — T3 Code Pattern)

### Components inside `wescodess/budds-bridge`
1. **Auth & Sync Client (`packages/core`):**
   - Device-code / localhost PKCE OAuth flow authenticating the user against Budds Cloud (`mcp.budds.app`).
   - Stores encrypted refresh token in OS keychain (`keytar` / native macOS Keychain / Windows Credential Manager / libsecret).
   - Subscribes to live session/handoff events via Budds API / Convex client so starting a session in Budds Web can dispatch directly to the learner's connected local companion.
2. **ACP & CLI Provider Adapters (`packages/providers`):**
   - Primary standard: **ACP (Agent Client Protocol)** — works out of the box with ACP-compliant local agents.
   - Official local CLI adapters: `codex` (OpenAI Codex CLI), `claude` (official local CLI; transparently warns users to use Console API key where Anthropic ToS restricts third-party GUI wrapping of consumer plans), `gemini`, `opencode`, and `ollama` / local OpenAI-compatible HTTP endpoints.
   - Never uploads provider credentials or local subscription tokens to Budds Cloud.
3. **Local MCP Bridge (`packages/mcp-proxy`):**
   - Exposes `budds.harness-mcp.v1` over local `stdio` to spawned agents, forwarding authenticated requests to `https://mcp.budds.app/v1`.
4. **Opt-In Local Code-Lab Verifier (`packages/lab-runner`):**
   - For technical objectives (Python, JS/TS, SQL, Git), runs learner-approved local test suites in a bounded working directory and submits a signed test-outcome summary (pass/fail + stdout hash + diff stats—never private unrelated files) to `budds_submit_attempt` alongside an unassisted conceptual defense prompt.

---

## 6. Phased Delivery & Exit Gates

| Slice | Target Milestone | Deliverable | Exit Gate |
|---|---|---|---|
| **S1 — Contract & OAuth Foundation** | M3a | Implement OAuth 2.1 PKCE + `budds.harness-mcp.v1` HTTP MCP server in `wescodess/budds` behind `LEARN_HARNESS_MCP_ENABLED = false` | 100% Learn Standard `#1`, `#12`, `#20` automated security tests pass (zero rubric/key leaks, zero cross-user access, `#642` parity 0-diff when off) |
| **S2 — Remote MCP Launch (ChatGPT & Claude)** | M3b | Verify Remote HTTPS MCP connector end-to-end in ChatGPT & Claude; publish 1-click setup guide | Full `budds_start_day → budds_get_session_context → budds_record_hint → budds_submit_attempt → budds_reflow_week` loop verified live syncing to Budds Web UI at `$0` Budds LLM COGS |
| **S3 — Public `wescodess/budds-bridge` Repo** | M3c | Initialize public MIT repo `wescodess/budds-bridge`; ship `npx budds-bridge` with Ollama + Codex/ACP drivers + local stdio MCP proxy | Clean local session runs through Budds Warm Focus UI using local Ollama & Codex CLI; laptop-closed fallback to Lane 1 open-weight cloud works seamlessly |
| **S4 — Local Code-Lab Verification** | M4/M5 | Add opt-in local test-runner plugin for CS/Python/SQL/Git tracks | Verified practical coding mastery + conceptual defense recorded in Convex Mastery Ledger |
