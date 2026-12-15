# Budds Open Education Harness — Integrated Execution Roadmap

**Date:** 2026-12-08  
**Status:** Execution roadmap reconciling Wayfinder `#355` (`origin/dev` Phases A–H) with the Personal University & Open Education Harness business vision  
**Related:** [`education-harness-business-strategy.md`](./education-harness-business-strategy.md), [`personal-university-gap-analysis.md`](./personal-university-gap-analysis.md), GitHub `#355`, `#642`, `#362`, `#482`, `#649`

---

## 1. Current Ground Truth (`origin/dev` vs. `main`)

Before sequencing work, two facts change everything compared to looking at `main` alone:

1. **`origin/dev` is 313 commits ahead of `main`**, driven by the active thread **Implement the Learn Anything Void** (162 PRs merged).
   - **Landed on `dev` (Phases A–D, default-off under `#642`):** Void route structure (`B`), measurement validity, test-only delayed checks, sealed responses & scorer harness (`C`), Learner Briefs (`D8`), calibration shortening plans (`D7`), formative feedback (`D10`), Markdown + Mermaid rich-content player (`D13/D14`), prerequisite gating & recovery (`D5/D16`), deferred revision replacement (`D6/D17`).
   - **Actively landing right now (Phase E, `#772`–`#791`):** Wave 1 PRs `#792` (`ts-fsrs@6.0.0` FSRS-7 scheduler), `#793` (Phase E contracts & 18 additive tables), and `#794` ("How you're learning" Design Climb surface) are open and nearing merge, followed by `E2–E4` (Concept Identity), `E6–E8` (FSRS-7 ledger & 30-day Mastery Ladder), `E9–E11` (3-Layer Learner Model: Knowledge / Support / Explicit Preferences), and `E12, E14–E16` (Split Notebook UI & Proof of Learning).
   - **Planned next in `#355` (accepted ADRs `0008`–`0016`):**
     - **Phase F:** Next-move planner (`ADR-0015`), typed graded activities (`ADR-0010`), milestone experiment (`ADR-0016`) — awaiting UI gate `#649`.
     - **Phase G:** Empty-KB discovery waterfall (`ADR-0011`, `ADR-0014`, `#482`: Wikimedia + Crossref + Exa Lite under $25/mo) + `T0/T1/T2` tiered provenance (`ADR-0009`).
     - **Phase H:** Expanding maps (lifelong progression), adaptive placement, capstones.

2. **The Biggest Risk Right Now Is the "Dark-Merge Cathedral" Trap:**
   Phases C, D, and E are world-class pedagogy and engineering, but **all of it sits dark-merged on `dev` behind `#642` / `#362`**, with zero open-weight cost routing, zero BYO-AI connectors (Local Companion / Remote MCP / BYOK), zero multi-subject Personal University OS loop, and zero monetization live for users.

---

## 2. Recommendation on the Active Thread: **Finish Phase E → Re-Sequence at the Phase E Exit Gate**

### Do NOT stop the active thread mid-Phase E
- **Why:** Phase E *is* the exact backbone required by the Personal University + Education Harness vision: **Concept Identity** (cross-subject & cross-Void graph), **FSRS-7** (strictly better than fixed `1/3/7/14/30d` spacing), **30-day Mastery Ladder** (verifiable transcript proof), and the **3-Layer Learner Model + Proof of Learning UI**.
- Stopping mid-Wave 1 would orphan 3 nearly-merged PRs (`#792`, `#793`, `#794`), waste accumulated Phase E orchestration state, and leave half-wired dark-merge flags.
- **Do NOT edit `convex/schema.ts`, `convex/learnV2*`, or `shared/learn-v2-*` from a second thread while Phase E is running**—you will cause merge conflicts and trip `#642` capability-off parity tests.

### DO checkpoint & re-sequence at the end of Phase E (before Phase F!)
Instead of blindly continuing `E → F → G → H` in the dark:
1. **Promote Phase G (Empty-KB Discovery + `T0/T1/T2` Provenance) AHEAD of Phase F's randomized sequencing experiment!**
   - *Reason:* Without Phase G + folderless entry, a learner cannot "learn anything from zero." And Phase F's milestone sequencing experiment (`ADR-0016`) needs *real active learners* to measure Day-30 gain anyway.
2. **Ship a real activated beta/launch (`main` promotion + open-weight defaults + Harness Pro billing + BYO-AI connectors)** right after Phase E + Phase G + Personal University Daily Loop — *then* run Phase F's adaptive experiments on real paying users!

### What to Run in Parallel *Right Now* (Zero Conflict with Phase E)
While the active thread finishes `E1`–`E16` on `dev`, run **3 disjoint, zero-conflict tracks** (each branched from `origin/dev`, touching zero Learn V2 schema/mutation files):
- **Parallel Track A (AI Cost & Routing):** Benchmark open-weight models (DeepSeek V3, Qwen3, Llama 4) + tiny judges against Budds' scorer harness and design the 4-lane model-router contract in `server/utils/ai-gateway.ts`.
- **Parallel Track B (Harness MCP & Local Companion Spec):** Freeze the **Budds Harness MCP tool contract** (`packages/budds-mcp` / `budds-bridge`) that will power *both* the T3-style Local Companion (ACP/CLI) and Remote MCP Server (`mcp.budds.app`).
- **Parallel Track C (Human Gates & Commercial Design):** Unblock `#362` (activation governance), `#642` (activation checklist), `#482` (Phase G Exa Starter profile), and complete UI concepts for the **Personal University Hub, 15-min Minimum Day, Weekly Review, and Pricing/BYO-AI Settings**.

---

## 3. Detailed Milestone Roadmap (M0 → M6)

Each milestone is bounded, shippable, and gated by objective, measurable exit criteria.

---

### Milestone M0 — Finish Phase E & Complete Zero-Conflict Prep *(Active Now · ~2–3 Weeks)*

**Goal:** Land Phase E cleanly on `dev` while completing non-conflicting benchmarks, MCP/bridge specs, and human activation decisions in parallel.

| Track | Scope | Owner / Thread |
|---|---|---|
| **M0.1 — Phase E Completion (`E1`–`E16`)** | Finish Wave 1 (`#792`, `#793`, `#794`) → `E2–E4` (Concept Identity) → `E6–E8` (FSRS-7 + Mastery Ladder) → `E9–E11` (3-Layer Learner Model) → `E12, E14–E16` (Split Notebook UI + WCAG/E2E exit suite) | Active thread (*Implement the Learn Anything Void*) |
| **M0.2 — Open-Weight Model Benchmark** | Run Budds' existing scorer & content evaluation harness across 20 representative lessons comparing current defaults vs. frontier open-weight models (DeepSeek V3, Qwen3, Llama 4) + structured judges (`laya-jev-product-strategy.md`) | Parallel track (eval script / `server/utils/`) |
| **M0.3 — Budds Harness MCP & ACP Bridge Spec** | Freeze the 8-tool `budds.harness-mcp.v1` contract (`budds_start_day`, `budds_get_session_context`, `budds_record_hint`, `budds_submit_attempt`, `budds_log_misconception`, `budds_save_session_draft`, `budds_manage_subject`, `budds_reflow_week`) + OAuth + local ACP bridge design + 4-lane conformance fixture suite | Parallel track (`docs/plans/`, `shared/learn-m3-harness-mcp.ts`) |
| **M0.4 — Owner Activation & Phase G Decisions** | Close `#362` (baseline/activation cutover rule), finalize `#642` activation blockers, confirm `#482` Phase G provider profile (Wikimedia + Crossref + Exa Starter) | Founder decision |

**Measurable Exit Criteria:**
- [ ] All Phase E tickets (`#776`–`#791`) merged to `dev`; `pnpm verify` + `#642` zero-diff parity + `E16` WCAG 2.1 AA E2E green.
- [ ] Measured open-weight model stack achieves **≥90% rubric agreement** vs. frontier baseline at **≤$0.03 total LLM COGS per completed study session** (target **≤$0.60/active learner/month**).
- [ ] MCP tool schema & activation checklist (`#642`/`#362`) signed off.
- [ ] Active thread pauses at Phase E exit gate before starting Phase F.

---

### Milestone M1 — "Learn Anything From Zero" (Phase G + Folderless Cold Start + Open-Weight Default) *(~3–4 Weeks)*

**Goal:** Anyone can open Budds with **zero uploaded files**, type any topic, get verified open-licensed evidence + transparent `T0/T1/T2` teaching, and run their first tutored session on cheap open-weight defaults.

**Deliverables:**
1. **Phase G Discovery Waterfall (`ADR-0009`, `ADR-0011`, `ADR-0014`):**
   - Keyless **Wikimedia** + **Crossref** + curated CC-licensed OER catalog (`OpenStax`, `MIT OCW`, `MDN`, `CS50`, `OpenLearn`, `Pro Git`) feeding the `open_database` lane with `rightsStatus: 'permitted'`.
   - **Exa Starter** web discovery adapter under the transactional Convex USD 25/mo reservation ceiling.
   - Visible `T0` (accepted source) / `T1` (fetched web) / `T2` (labelled model knowledge — analogies/bridges only, never awards mastery) provenance badges.
2. **Folderless Mission Creation & Guided Intake:**
   - Remove the mandatory pre-existing folder wall in `/app/learn/create` (auto-provision a backing folder cleanly when starting from OER/web).
   - Add optional 1-question-at-a-time conversational scoping intake ("Help me build a plan") alongside the fast Outcome Canvas form.
3. **Open-Weight Default Model Router:**
   - Wire task-based routing in `server/utils/ai-gateway.ts` (open-weight default for tutoring/blueprints/sessions; tiny judge cascade for entailment/rubrics; cost telemetry logged without raw learner payloads).
4. **Activation Gate & First `dev → main` Release (Closed Beta):**
   - Clear `#642` blockers, enable Learn V2 + Phases C/D/E/G for beta cohort, merge `dev → main`, and deploy.

**Measurable Exit Criteria:**
- [ ] A fresh user with **0 uploaded documents** creates a mission on 5 diverse topics (e.g., Python, Macroeconomics, Linear Algebra, SQL, Technical Writing) and reaches a grounded, playable session in **< 3 minutes**, with **≥80% of foundational topics resolved via zero-dollar OER/open-database lanes**.
- [ ] Real session COGS verified at **≤$0.03/session** in production telemetry; monthly search spend strictly bounded ≤$25 ceiling with fail-closed reservation tests passing.
- [ ] Learn V2 + Phases C–E + G live on `main` for an initial 20–50 user private beta cohort.

---

### Milestone M2 — The Personal University Daily Loop & In-Session Tutor *(~3–4 Weeks)*

**Goal:** Close the experiential gap with `Personal_University_Starter_Kit.zip` so Budds feels like a calm, lifelong, interactive Personal University — not a one-off study mission.

**Deliverables:**
1. **In-Session Grounded Tutor Sidekick:**
   - Scoped to the session's pinned `sourceSnapshotIds` + Phase D/E Learner Brief.
   - Calm Warm Focus controls inside the Session Void: **Explain simpler**, **Go deeper**, **Show diagram** (Mermaid), **4-tier progressive hint ladder (`H1 Question → H2 Strategy → H3 Partial Example → H4 Worked Solution`)**, **Revise before answer**, and **Try a fresh independent problem** after assisted help.
   - Persist session phase, draft responses, and active study minutes in Convex (partial `END SESSION` never loses work).
2. **Lifelong Multi-Subject Portfolio & Unified Weekly Scheduler:**
   - Expose **Active / Maintenance / Paused / Archived** lifecycle + subject priority (`High / Medium / Low`) in the UI.
   - Lift weekly availability budget into the cross-topic Learner Profile so multiple active subjects share **one conflict-free weekly timetable** with explicit feasibility tradeoffs when enrolling a new subject.
   - **Expanding Maps (Phase H core):** Completing a mission proposes **Advance to Level N+1** (carrying Concept Identity proof forward) or **Move to Maintenance** (FSRS-7 periodic recall).
3. **Daily & Weekly Accountability Without Guilt:**
   - `/app/learn/today` daily briefing with **1-tap energy selector** (`Full 45m / Standard 25m / 15-min Minimum Day`).
   - Wire `reflowFutureIncomplete` & missed-session recovery UI + post-acceptance availability editing.
   - Deterministic **Weekly Review** card (planned vs. actual minutes, retained capabilities, recurring blockers, gentle load easing after consecutive misses).
   - Persistent **Misconception Register** tab in "How you're learning" (aggregating `misconceptionTags` with resolution tracking).
4. **Calendar & Portable Transcript Polish:**
   - Batch **Book Week** Google Calendar projection + FreeBusy check during plan preview + **`.ics` export** fallback.
   - **Verified Academic Transcript** export (clean Markdown/PDF built directly from Phase E's Proof of Learning & Mastery Ladder ledger).

**Measurable Exit Criteria:**
- [ ] Beta learners run **≥2 concurrent active subjects** with zero overlapping scheduled sessions across subjects.
- [ ] **≥70% of started sessions complete** (or record partial progress cleanly on early exit) with zero lost drafts on reload.
- [ ] **Day-14 retention ≥35%** among beta learners who complete at least 2 sessions; **≥25% use 15-min Minimum Day or auto-reflow** instead of abandoning after a missed day.
- [ ] Exported Markdown/PDF Transcript reproduces exact server-verified Independent & Retained proof dates with zero private-source leaks.

---

### Milestone M3 — The Personal University 4-Lane "Open Education Harness" & Monetization Launch *(~4–5 Weeks)*

**Goal:** Turn Budds into the flagship **Personal University 4-Lane Open Education Harness** where anyone can use open defaults *or* bring their own ChatGPT/Claude/API/local subscriptions, configure their harness in M3-B Settings, and turn on recurring revenue.

> **Owner Scope Decision (`2026-12-14`, Option 1):** **Tier 3 Sandboxed "Void Lab" v1 (`sandbox.budds.app` iframe applets)** is **deferred out of Milestone M3** in favor of centering M3 cleanly on the **Personal University 4-Lane Open Education Harness** (Remote MCP `mcp.budds.app`, Local Companion `wescodess/budds-bridge`, BYOK & OpenRouter OAuth PKCE + M3-B Harness Settings, and M3-C Flagship Personal University Landing & Pricing + Billing + 10 Public CC-licensed OER Starter Tracks).

**Deliverables:**
1. **Shared Budds Harness MCP Server (`mcp.budds.app` — Lane 3):**
   - OAuth-authenticated Remote HTTPS MCP Server exposing the 8 frozen `budds.harness-mcp.v1` authoritative Convex Learn tools ([`budds-harness-mcp-and-local-bridge-spec.md`](../plans/budds-harness-mcp-and-local-bridge-spec.md), `shared/learn-m3-harness-mcp.ts`) for **ChatGPT (Apps/Connectors)** and **Claude (Remote MCP Connectors / Claude Desktop)** — zero CLI install, works on mobile/web, `$0` LLM COGS to Budds.
2. **Budds Local Companion / ACP Bridge (`wescodess/budds-bridge` — Lane 2, T3 Code Pattern):**
   - Lightweight open-source (MIT) local bridge / desktop wrapper spawning the user's local authenticated CLI/ACP agents (`codex`, `claude`, `gemini`, `opencode`, `ollama`), injecting Budds MCP tools, syncing live to Convex, and enabling **local code-lab test verification** for technical tracks.
3. **BYOK & OpenRouter OAuth PKCE + M3-B Harness Settings (Lane 4):**
   - 1-click OpenRouter OAuth PKCE + encrypted direct API keys (OpenAI/Anthropic/Gemini, reusing `server/utils/calendar-tokens.ts` AES-GCM pattern) selectable in M3-B Harness Settings while keeping Convex authoritative for mastery & evidence.
4. **M3-C Flagship Personal University Landing & Pricing + Billing (Stripe / Polar) + 10 Public CC-Licensed OER Starter Tracks:**
   - Promote **Learn Anything ("Personal University")** as the primary Budds landing page & app front door (`/app/learn`), with Folders/Chat/Audio/Flashcards positioned as integrated harness surfaces.
   - Ship 3 initial tiers + metered top-ups: **Free ($0)**, **Harness Pro ($10/mo or $89/yr)**, **Studio ($22/mo or $199/yr)**.
   - Ship **10 Flagship Public CC-licensed OER Starter Tracks** (curated OER paths: CS Foundations, Python, SQL & Data, Web Dev, Economics, Statistics, Linear Algebra, Technical Writing, Critical Thinking, System Design).
   - *Deferred out of M3 (`2026-12-14` Option 1):* **Tier 3 Sandboxed "Void Lab" v1 (`sandbox.budds.app` iframe applets, `ADR-0010`)** is deferred out of Milestone M3 to post-M3 / M4+ so M3 ships cleanly around the 4-lane Personal University Open Education Harness.

**Measurable Exit Criteria:**
- [ ] End-to-end verified sessions succeed across **all 4 AI lanes** (Open-Weight Default, Local Companion `wescodess/budds-bridge`, Remote MCP `mcp.budds.app` in ChatGPT & Claude, BYOK/OpenRouter) with **identical Convex mastery & entailment authority**.
- [ ] **M3-B Harness Settings & M3-C Personal University Launch** pass end-to-end verification: BYOK AES-GCM encrypted keys & OpenRouter OAuth PKCE connect cleanly with Convex authoritative, Stripe/Polar billing & entitlements gate Free / Harness Pro / Studio accurately, and all **10 Public CC-licensed OER Starter Tracks** launch cold-start sessions from the flagship Personal University landing & `/app/learn` front door *(Tier 3 Sandboxed "Void Lab" v1 deferred out of M3 per `2026-12-14` Option 1 scope decision)*.
- [ ] **Gross margin ≥85%** on Harness Pro subscribers (blended LLM COGS ≤$0.80/mo; ~$0 for MCP/Local Bridge/BYOK users) and **≥70%** on Studio subscribers.
- [ ] Public launch targets (first 60 days): **500+ active learners**, **≥5% Free → Paid conversion**, **≥30% of paid users actively connecting BYO-AI (MCP, Local Companion, or BYOK)**.

---

### Milestone M4 — Multimodal Studio, Tier 2 Micro-Labs & Adaptive Pedagogy (Phase F + Audio/Oral/Flashcards) *(~4–6 Weeks)*

**Goal:** Deliver the multimodal & interactive lab superpower no chat app can replicate, while rolling out Phase F's typed activities & adaptive next-move planner on real learner traffic.

**Deliverables:**
1. **Tier 2 Parameterized Micro-Labs (High-Reliability Interactive Engines for Open Models):**
   - Ship the first 4 themed, JSON-configured interactive engines rendered natively in Vue/WASM (<100ms load, 99% reliable on cheap open-weight defaults):
     - **Interactive Curve / Slider Plotter** (math, calculus, economics, finance, physics, ML loss curves).
     - **Algorithm / State-Machine Stepper** (CS data structures, network flows, biological/process steps).
     - **Client-Side WASM SQL / Python / JS Runner** (Pyodide / SQLite WASM — interactive coding with zero server sandbox cost).
     - **Probability / Distribution / Bayes Simulator** (Monte Carlo & slider bars).
   - Enable **concept-level caching** so verified community Tier 2/3 interactive labs attach to public Verified Tracks at `$0` repeat generation cost.
2. **Unify Budds' Existing Voids via Phase E Concept Identity:**
   - **Audio Overviews → Milestone Lectures:** One-click grounded two-host audio overview per milestone/subject, billed cleanly under Studio tier / media packs.
   - **Oral Teach-Back & Speaking Protocol (`SPEAK`):** Use Workers AI Whisper + Audio Interjections for spoken explanation practice with intelligibility & organization feedback.
   - **SM-2 Flashcards & Quizzes → Maintenance Drills:** Auto-generate 5-minute maintenance retrieval cards linked to `Independent`/`Retained` Concept IDs.
   - **Active-Viewing Video Protocol:** Verified educational videos (via accessible captions/transcripts) with pre-watch prediction → takeaways/uncertainty → fresh transfer + text fallback.
3. **Phase F Implementation (`ADR-0010`, `ADR-0015`, `ADR-0016`):**
   - Complete UI design gate `#649` and ship Tier 1 typed graded activities (single-choice, numeric, structured, cloze, matching, ordering, code/rubric) + step-by-step next-move planner.
   - Run the preregistered milestone-level adaptive vs. fixed sequencing experiment on real active learners, evaluating whether Tier 2/3 interactive labs improve 7-day/30-day delayed retention.

**Measurable Exit Criteria:**
- [ ] Tier 2 Micro-Labs achieve **≥98% schema-valid render rate** on open-weight default models with **<100ms client interaction latency** and full keyboard/text-fallback parity.
- [ ] **≥30% of Studio subscribers** engage with ≥2 modalities (e.g., Session Void + Audio Overview, Oral Teach-Back, or Interactive Micro-Lab) weekly.
- [ ] Phase F experiment accrues valid Day-30 Verified Learning Gain data with zero baseline/treatment contamination (`#642` & `ADR-0016`).
- [ ] Studio tier upgrade rate reaches **≥25% of paid subscribers** with positive unit margin per audio minute.

---

### Milestone M5 — Capstones, Applied Portfolio Defense & Open Track Ecosystem (Phase H + B2B Pilot) *(Months 5–6+)*

**Goal:** Expand LTV, organic distribution, and B2B revenue through verifiable real-world competence.

**Deliverables:**
1. **Applied Capstones & Portfolio Defense (Phase H + `mode: 'apply'`):**
   - Attach real deliverables (GitHub repos, runnable local lab passes via `budds-bridge`, essays, case studies, incident writeups) paired with an unassisted defense check ("Why did you choose X over Y?").
   - Public, cryptographically anchored **Verifiable Competence Links** for resumes/LinkedIn.
2. **Creator & Community Track Publishing:**
   - Open Track Schema + Fork/Publish flow so educators and learners publish curated OER or original Budds Tracks (free public tracks for SEO/viral acquisition; optional paid creator tracks with platform rev-share).
3. **Teams & Academies Tier ($29/seat/mo):**
   - Org-level private Tracks, anonymized cohort mastery & retention dashboards, org BYOK + Zero Data Retention (`requireZeroDataRetention` already in `server/utils/ai-gateway.ts`), and SSO.

**Measurable Exit Criteria:**
- [ ] **≥100 community/creator-published Verified Tracks** live and forkable.
- [ ] **2–3 paying B2B / bootcamp pilot teams** running cohort tracks with measurable 30-day retention reporting.
- [ ] Net dollar retention >100% driven by Studio upgrades, lifelong multi-subject enrollment, and Team seats.

---

## 4. Visual Dependency Sequence

```mermaid
flowchart LR
    M0["M0: Finish Phase E (Active Thread)\n+ Parallel Open-Weight Bench & MCP Spec"]
    M1["M1: Phase G Empty-KB OER\n+ Folderless + Open-Weight Defaults\n+ Beta Launch on main"]
    M2["M2: Personal University OS\n+ Live Session Tutor + Multi-Subject\n+ Minimum Day & Weekly Review"]
    M3["M3: Personal University 4-Lane Harness\n+ Remote MCP + Local Companion (budds-bridge)\n+ BYOK/M3-B + M3-C Billing & 10 OER Tracks"]
    M4["M4: Multimodal Studio\n+ Tier 2 Micro-Labs (WASM/Plotter)\n+ Phase F Adaptive Activities"]
    M5["M5: Capstones & Portfolio Defense\n+ Creator Tracks + Teams ($29/seat)"]

    M0 --> M1 --> M2 --> M3 --> M4 --> M5
```

---

## 5. Immediate Action Checklist (This Week)

1. **Let `[Implement the Learn Anything Void]` finish Phase E (`E1`–`E16`) uninterrupted** — add a clear note/stop-point so it pauses after `E16` instead of auto-starting Phase F.
2. **Sync any new work branches off `origin/dev`** (never `main`, which is 313 commits behind).
3. **Kick off Parallel Track M0.2 (Open-Weight Benchmark) & M0.3 (Budds MCP + Local ACP Bridge Spec)** immediately in isolated branches with zero touch on Phase E files.
4. **Resolve the 3 owner-only gates (`#362`, `#642`, `#482`)** so M1 can begin the moment Phase E lands.
