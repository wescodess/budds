# M0.3 Spec: Budds Harness MCP Server & Open-Source Local ACP Bridge (`budds-bridge`)

**Date:** 2026-12-08  
**Status:** Architecture & contract specification (zero runtime mutation to Phase E dark-merge surface)  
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
- `budds_get_session_context` marks `assessmentMode: 'sealed_in_app_preferred'` and returns a direct deep link (`https://budds.app/app/learn/today`) for distraction-free, unassisted completion inside Budds' Session Void—preventing an external chat model from accidentally giving unrecorded hints during a delayed transfer proof.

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
| **S2 — Remote MCP Launch (ChatGPT & Claude)** | M3b | Verify Remote HTTPS MCP connector end-to-end in ChatGPT & Claude; publish 1-click setup guide | Full `start_day → study → hint → submit_attempt → reflow_week` loop verified live syncing to Budds Web UI at `$0` Budds LLM COGS |
| **S3 — Public `wescodess/budds-bridge` Repo** | M3c | Initialize public MIT repo `wescodess/budds-bridge`; ship `npx budds-bridge` with Ollama + Codex/ACP drivers + local stdio MCP proxy | Clean local session runs through Budds Warm Focus UI using local Ollama & Codex CLI; laptop-closed fallback to Lane 1 open-weight cloud works seamlessly |
| **S4 — Local Code-Lab Verification** | M4/M5 | Add opt-in local test-runner plugin for CS/Python/SQL/Git tracks | Verified practical coding mastery + conceptual defense recorded in Convex Mastery Ledger |
