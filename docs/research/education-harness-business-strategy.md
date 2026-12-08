# Budds as an Open Education Harness — Product Positioning, AI Architecture & Business Strategy

**Date:** 2026-12-08  
**Status:** Strategic product & monetization blueprint  
**Related:** [`personal-university-gap-analysis.md`](./personal-university-gap-analysis.md), [`laya-jev-product-strategy.md`](./laya-jev-product-strategy.md), [`../learn-v2-production-experience.md`](../learn-v2-production-experience.md)

---

## 1. The Core Thesis: Build the "Education Harness," Not Another AI Wrapper

Just as software engineering evolved from pasting code into ChatGPT to dedicated **coding harnesses** (Cursor, Claude Code, Codex, T3 Code) that wrap commoditizing LLMs with repo state, test runners, git diffs, and approval gates, **self-directed learning needs an Education Harness**.

Foundation models already contain vast knowledge and get cheaper every quarter—**raw model intelligence is a depreciating commodity.** What raw chat apps *do not* provide—and structurally struggle to enforce—is the learning harness:

1. **Verified Knowledge & Rights-Safe Grounding:** Your documents + openly licensed textbooks/courses (OER) + atomic claim-to-excerpt entailment verification.
2. **Server-Authoritative Mastery & Retention:** Placement, progressive fading hints (`H1–H4`), unassisted transfer checks, delayed retention gates (`7d → 14d → 30d`), and a persistent Misconception Register.
3. **Life-Fit Execution:** Cross-subject weekly budgets, 15-minute low-energy Minimum Days, deterministic DST-safe scheduling, automatic reflow on missed sessions, and live Google Calendar / `.ics` sync.
4. **Multimodal Modality Switching:** Grounded Socratic chat, two-host Audio Overviews + live interjections, Mermaid diagrams, SM-2 Flashcards, and Quizzes unified around the same capability map.
5. **Verifiable Proof of Competence:** An immutable, evidence-linked Academic Transcript & Portfolio Defense proving what a learner can actually do independently—not which videos they clicked play on.

### Product Hierarchy Repositioning
Make **Learn Anything ("Your Personal University")** the flagship front door and selling proposition of Budds. Reposition existing Budds surfaces as **integrated modalities inside the harness**, not five disconnected tools:

- **Learn Anything (Flagship Core):** Personal University HQ, multi-subject registry, capability maps, Session Void, Today / Minimum Day, Weekly Review, Transcript.
- **Folders & OER Library:** The evidence vault feeding every learning mission.
- **RAG Chat:** The evidence-locked Socratic tutor inside a session or subject.
- **Audio Overviews + Interjections:** Audio lectures for passive/commute review + oral teach-back & defense.
- **Flashcards & Quizzes:** Rapid retrieval and long-term maintenance drills linked to capabilities.

---

## 2. The 4-Lane AI Architecture: Open-Weight Defaults + Bring Your Own AI (T3 Code Pattern + MCP + BYOK)

### Strategic & Policy Reality Check on Consumer Subscriptions
There are two very different ways third-party tools interact with consumer AI subscriptions (ChatGPT Plus/Pro, Claude Pro/Max, Gemini):

1. **Cloud OAuth token proxying (Avoid):** Extracting or proxying consumer Claude Pro/Max OAuth tokens from a hosted SaaS server violates Anthropic's Consumer ToS and is actively blocked server-side (`400/401` rejections). Relying on unofficial consumer session tokens in a hosted cloud app is brittle across providers.
2. **Local CLI / ACP Bridge (The T3 Code Pattern) + Official Remote MCP Connectors:**
   - **T3 Code's architecture** runs a lightweight **local control plane / desktop companion** on the user's machine that spawns the user's already-authenticated official local CLIs or **ACP (Agent Client Protocol)** agents (`codex`, `claude`, `gemini`, `opencode`, `antigravity-acp`, `ollama`) without reselling or proxying tokens in the cloud.
   - **Two caveats to design around for Budds' "anyone learns anything" vision:**
     - *Audience reach:* Non-technical learners (students, medical/finance/language learners, mobile/Chromebook users) will not install terminal CLIs or run a local desktop daemon.
     - *Platform policy risk:* Anthropic has tightened ToS enforcement around third-party GUI wrappers automating consumer Claude plans, whereas OpenAI Codex CLI / Gemini CLI / OpenCode / Ollama are permissive and **Remote MCP Connectors** inside official ChatGPT/Claude apps are 100% explicitly sanctioned by both OpenAI and Anthropic.

**The winning architecture is a 4-lane pluggable execution layer** where **Convex Learn V2 remains the single authoritative Education Harness** and **one shared Budds MCP tool surface** powers both the Local Companion (T3 Code style) and Remote MCP Connectors:

### Lane 1 — Built-In Open-Weight Default Stack (Zero Friction, Everyone, Mobile/Web)
Out of the box, with zero CLI install or API keys required, Budds routes each harness task to the best cost-effective open-weight / specialized model through Budds' existing Cloudflare AI Gateway → OpenRouter + Workers AI pipeline (`server/utils/ai-gateway.ts`):

| Harness Task | Model Tier | Target Economics |
|---|---|---|
| Scheduling, DST, DAG, score arithmetic, mastery transitions, reflow | Pure deterministic TypeScript + Convex | **$0** |
| Claim entailment, rubric criterion checks, misconception tagging, concept routing | Specialized tiny judges (Jev shadow → self-hosted Laya / small open structured models) | **~$0.00001–$0.00005 / call** |
| Socratic tutoring, `SIMPLIFY`/`DEEPER`, blueprint drafting, session content, Mermaid diagrams, cards/quizzes | Frontier open-weight workhorses (e.g., DeepSeek V3/R1, Qwen3, Llama 4, Mistral via OpenRouter/Workers AI — swappable via server routing table) | **~$0.15–$0.60 / 1M tokens** |
| Audio Overviews & Speech | Gemini 3.1 Flash TTS + Cloudflare Workers AI Whisper | Metered in Studio tier / add-on packs |

**Commercial impact:** Active learners on default open-weight models cost Budds roughly **$0.20–$0.75/month** in LLM inference (10–25× cheaper than wrapping frontier closed models), enabling a real free tier and **80–90% SaaS gross margins**.

### Lane 2 — Budds Local Companion / ACP Bridge (The T3 Code Pattern — Builders & Power Learners)
A lightweight **Budds Desktop App / Local Companion (`npx budds-bridge` or Electron/Tauri wrapper)** runs on the learner's Mac/Windows/Linux machine and drives their locally authenticated official CLIs / ACP agents (`codex`, `claude`, `gemini`, `opencode`, `cursor`, `ollama`) using the **Agent Client Protocol (ACP)** + Budds' MCP tool surface:
- **Budds Warm Focus UI, User's Local Subscription:** Learners stay inside Budds' distraction-free Session Void, Learning Map, and Evidence Desk while inference executes locally via their installed CLI/ACP provider (**$0 LLM COGS to Budds**).
- **Real Local Code & Lab Verification (Unique Superpower):** For technical subjects (CS, Python, SQL, Git, QA, DevOps), the local companion can run real tests, linters, and git checks on the user's machine to verify practical mastery—without Budds paying for cloud code sandboxes.
- **Zero Relay Headache via Convex:** Unlike T3 Code (which needs local SQLite + Tailscale/T3 Connect relays to sync devices), Budds' Local Companion writes session progress, attempts, and mastery directly to **Convex**, so web/tablet/phone stay live-synced automatically—and seamlessly fall back to Lane 1 (open-weight cloud) when the laptop is closed.
- **Policy hygiene:** Keep the local bridge strictly user-initiated, transparent about provider ToS (encouraging official API/Console keys where a provider like Anthropic restricts consumer plans in third-party GUIs), and never proxy consumer credentials through Budds servers.
- **Repository boundary:** Ship `budds-bridge` (CLI, optional desktop wrapper, ACP provider adapters, stdio MCP proxy, local code-lab runner, and public Track JSON schema) in a **separate public MIT-licensed repository (`wescodess/budds-bridge`)** talking to private `wescodess/budds` strictly over the versioned OAuth HTTPS contract (`budds.harness-mcp.v1`). See [`docs/plans/budds-harness-mcp-and-local-bridge-spec.md`](../plans/budds-harness-mcp-and-local-bridge-spec.md).

### Lane 3 — Official Remote MCP Server (`mcp.budds.app` — Non-Technical ChatGPT & Claude Subscribers)
Using the **exact same MCP tool surface as Lane 2**, Budds exposes an official **Remote HTTPS MCP Server with OAuth** that plugs directly into **ChatGPT (Apps/Connectors)** and **Claude (Remote MCP Connectors / Claude Desktop)**—zero terminal or desktop install required, works on phones/iPads/Chromebooks, and 100% within both OpenAI and Anthropic ToS.

Shared Budds MCP Tools (used by both Lane 2 Local Companion and Lane 3 Remote MCP):
- `budds_start_day` — retrieves energy-adjusted plan, due reviews, and active subject priorities.
- `budds_get_session_context` — fetches rights-verified source excerpts & current objective rubric.
- `budds_record_hint` / `budds_submit_attempt` — persists hint tier (`H1–H4`), runs server-authoritative rubric scoring, updates `masteryRecords`, and schedules `7d/14d/30d` reviews.
- `budds_log_misconception` / `budds_reflow_week` — records errors and updates the deterministic schedule + Google Calendar.

**Distribution flywheel:** Directly converts the exact audience using prompt packs like `Personal_University_Starter_Kit.zip`: *"Keep your ChatGPT or Claude subscription—connect Budds and never copy-paste `STUDENT_STATE.md` again."*

### Lane 4 — Bring Your Own API Key / OpenRouter OAuth (Web & Mobile Frontier Access)
For learners who want frontier closed models directly inside Budds' web/mobile Session Void without running a desktop app:
- **OpenRouter OAuth PKCE** (1-click funded wallet, zero manual key copy-paste).
- **Direct API Keys** (OpenAI, Anthropic, Google Gemini, Groq) encrypted at rest using the existing AES-GCM pattern (`server/utils/calendar-tokens.ts`).

**Universal Authority Invariant (Across All 4 Lanes):** Regardless of whether Lane 1, 2, 3, or 4 generates explanations and hints, **Convex + Budds' verification layer always own** evidence acceptance, entailment checks, rubric score arithmetic, mastery state transitions, schedules, and transcripts.

---

## 2.5. The 3-Tier "Guided Freedom" Generative UI Architecture (Extending `ADR-0010`)

Users expect modern AI apps (ChatGPT, Claude Artifacts) to generate live, interactive visuals tailored to what they are learning. However, letting an LLM generate unrestricted UI for everything breaks three things Budds depends on: **retention** (novel UI chrome creates extraneous cognitive load / seductive-details penalties), **mastery & security** (answer keys cannot live in client JS; arbitrary scripts on the main origin break XSS/WCAG guarantees), and **open-weight economics** (cheap open models reliably output strict JSON, not 400 lines of bug-free bespoke React/HTML).

Budds solves this by extending `ADR-0010` and `ADR-0008` into a **3-tier Generative UI stack** tailored by **Content Fit + Phase E's 3-Layer Learner Model (`Knowledge`, `Support`, `Explicit Preferences`)**—never by debunked "learning styles":

| Tier | Mechanism | Share of Experience | Model Compatibility | Safety & Mastery Boundary |
|---|---|---|---|---|
| **Tier 1 — Composable Typed UI (A2UI / `shadcn-vue`)** | Model outputs strict JSON composing ~17 graded activities + ~13 lesson blocks (steppers, compare tabs, `T0/T1` charts, Shiki diffs, KaTeX, Mermaid, dialogue bubbles, scenario branches). Vue renders them natively. | **~85% of sessions** + **100% of graded checks** | Runs reliably (~99%) on cheap open-weight defaults | Server-graded, answer keys stay in Convex, 100% WCAG 2.1 AA, native Warm Focus (`DESIGN.md`) |
| **Tier 2 — Parameterized Micro-Labs** *(Brilliant / Desmos model)* | Budds ships **5–8 themed interactive Vue/WASM engines** (Interactive Curve/Slider Plotter, Algorithm/State Stepper, Client-side WASM SQL/Python/JS Runner, Clickable SVG Hotspot Inspector, Probability/Monte-Carlo Simulator). Model supplies only a ~20-line JSON config. | High-frequency STEM, CS, finance, economics, data & systems intuition | Runs reliably (<100ms) on cheap open-weight defaults | Deterministic, mobile-friendly, zero server sandbox cost, native Warm Focus |
| **Tier 3 — Sandboxed Free-Form Applets ("Void Lab")** | On demand (*"Build an interactive simulation for this"*), model generates a self-contained HTML/SVG/Canvas/JS applet rendered in an **isolated separate-origin iframe** (`sandbox.budds.app`, `sandbox="allow-scripts"`, no `allow-same-origin`, strict CSP, zero access to auth/Convex). | Bespoke visual mental models no template covers (waveforms, custom physics, CSS playgrounds, timelines) | Code-strong open models (Qwen-Coder / DeepSeek) **or shines on user's BYO Claude/ChatGPT/Local Companion at `$0` COGS** | Strictly labelled **`T2 · Exploratory Simulation`** (`ADR-0009`); never awards mastery directly |

**Four rules that make Budds' live UI beat ChatGPT/Claude Artifacts:**
1. **Automatic Warm Focus Theme Injection:** Every Tier 3 sandbox automatically inherits Budds' stone/amber palette (`#1c1917`, `#292524`, `#fafaf9`, `#f59e0b`, `DM Sans` / `Inter`) so generated labs feel natively crafted rather than visually jarring.
2. **Mandatory Exploration → Transfer Bridge:** After a learner manipulates a Tier 2/3 interactive visual, Budds presents one grounded prediction or transfer prompt tied to `T0` evidence—converting visual intuition into verifiable retention.
3. **Concept-Level Caching & Track Reuse:** High-value, user-stripped Tier 3 applets can be reviewed and cached per Concept ID inside Verified Tracks, giving subsequent learners instant interactive labs at **`$0` generation cost**.
4. **Measured by Delayed Retention:** Every new interactive format is judged by 7-day / 30-day unassisted recall (`learn-anything-activity-catalogue.md`); formats that entertain without improving delayed transfer are dropped.

---

## 3. Target Segments & Beachhead Sequencing

| Priority | Segment | Core Pain | Why Budds Wins | Go-To-Market Motion |
|---|---|---|---|---|
| **1 (Beachhead)** | **Self-directed career switchers, builders & lifelong learners** (tech, data, finance, design, language) | Stuck in tutorial/YouTube/ChatGPT hell; zero retention structure; can't prove competence | Open OER catalog + Personal University lifelong loop + works with existing ChatGPT/Claude via MCP or open defaults | Launch "Personal University OS" open starter tracks + free Budds MCP connector + shareable verified transcripts on X/Reddit/HN/LinkedIn |
| **2 (Fast Follow)** | **University, grad & certification learners** (STEM, med/MCAT, AWS/cloud, CFA, bar) | Massive PDF/slide folders + fixed exam deadlines | Folder-grounded evidence + deadline feasibility engine + Audio Overviews for commute review | Campus / certification-specific starter packs; convert post-exam users into lifelong `Maintenance` or career tracks to avoid seasonal churn |
| **3 (Expansion B2B/B2B2C)** | **Bootcamps, indie educators, & technical teams** | 5–10% course completion; no proof learners retained skills from internal docs/courses | Publish verifiable **Budds Tracks** (sources + capability map + rubrics) with mastery retention dashboards & ZDR (`requireZeroDataRetention` already in `ai-gateway.ts`) | Creator track publishing (free distribution + optional rev-share) → Team seat licensing |
| **Avoid Early** | **K–12 schools / minors** | Long procurement cycles + COPPA/FERPA compliance overhead | Not aligned with adult continuing-education positioning or current provider age policies | Revisit only after adult/prosumer PMF |

---

## 4. Monetization Model & Unit Economics

### Guiding Principle: **Monetize the Harness, Not Token Markup**
Marking up LLM tokens creates a race to the bottom and punishes users who bring their own AI. Instead, charge a clean, affordable subscription for the **durable learning infrastructure** (unlimited subjects, unified scheduling, retention engine, calendar sync, MCP server, storage/RAG, transcripts) and price **heavy variable media compute** (Audio Overviews / managed frontier models) in a higher tier or credit pack.

### Recommended Pricing Tiers

| Tier | Price | Target Persona | What's Included | Gross Margin Logic |
|---|---|---|---|---|
| **Free — Explorer** | **$0** | First-time learners testing Personal University | • 2 Active subjects<br>• Curated OER (`open_database`) + 50 MB folder library<br>• Built-in open-weight tutoring (generous daily cap)<br>• 15-min Minimum Day & spaced retention<br>• `.ics` calendar export | Acquisition funnel; COGS capped at ~$0.10–$0.25/active user/mo via open-weight models & OER |
| **Harness Pro** *(Core Flagship)* | **$10/mo** *(or $89/yr)* | Self-learners & existing ChatGPT/Claude subscribers | • **Unlimited** Active & Maintenance subjects<br>• Unified cross-subject weekly scheduler & auto-reflow<br>• Live Google Calendar 2-way sync<br>• Full Misconception Register & Weekly Reviews<br>• **All BYO-AI Connectors:** **Budds Local Companion / ACP Bridge** (T3 Code pattern for local CLI/ACP providers + Ollama), **Budds Remote MCP Server** (ChatGPT & Claude web/mobile), and **BYOK / OpenRouter OAuth**<br>• **Tier 2 Micro-Labs + Tier 3 Sandboxed Void Lab** (powered by open-weight code models or user's BYO Claude/ChatGPT)<br>• Built-in open-weight model allowance (high cap)<br>• 2 GB document/RAG storage<br>• Shareable Markdown/PDF Verified Academic Transcript | **85–95% gross margin.** Open-weight COGS ~$0.40–$0.80/mo; Local Companion, MCP, and BYOK users have near-$0 LLM COGS. Low enough that a $20/mo ChatGPT/Claude subscriber adds it without hesitation ("No double-paying for AI") |
| **Studio** *(All-In Managed)* | **$22/mo** *(or $199/yr)* | Busy learners who want zero key setup + Audio/Voice | • Everything in Harness Pro<br>• **Managed Audio Overviews & live voice interjections** (monthly minute allowance + top-up packs)<br>• Managed frontier reasoning models included (no BYOK required)<br>• Oral teach-back & portfolio capstone defense<br>• 10 GB library + higher web-research allowance | Covers variable TTS + frontier LLM COGS (~$3–$6/mo at median usage) while keeping ~70–75% gross margin |
| **Teams & Academies** *(Phase 2 B2B)* | **$29/seat/mo** | Engineering teams, bootcamps, cohort academies | • Private & publishable Verified Learning Tracks<br>• Cohort mastery & retention analytics (anonymizable)<br>• Org-level BYOK + Zero Data Retention (ZDR)<br>• Custom domain transcripts & SSO | High ACV, low churn; monetizes Budds' existing enterprise-grade audit & ZDR infrastructure |

### Optional Secondary Revenue Streams (Post-PMF)
1. **Media & Compute Top-Up Packs:** One-time packs (e.g., $9 for extra Audio Overview hours or managed frontier credits) so heavy listeners never hit a dead end.
2. **Creator Track Marketplace:** Indie educators publish free or paid Budds Tracks (curated sources + verified capability maps + rubrics). Free tracks drive organic SEO/signups; paid tracks take a 15–20% platform fee.
3. **Employer-Verifiable Competence Links:** Cryptographically anchored links to a learner's delayed unassisted transfer record & portfolio defense (authentic anti-cheating proof of skill in an AI-saturated hiring market).

---

## 5. Defensible Moat (Why OpenAI / Anthropic Won't Easily Clone This)

1. **Model Neutrality & Ownership:** ChatGPT and Claude will never let you bring a competitor's model, run local Ollama, or carry a cross-provider verified academic record across models for years. Budds is **Switzerland for learning**—the learner owns their state, evidence, and model choice.
2. **Anti-Sycophancy Architecture:** Consumer chat apps optimize for session engagement and conversational agreeableness. Budds' server-authoritative state machine (`guided ≠ independent ≠ retained`, ≥7-day delayed transfer, fail-closed entailment) is built to prevent the *illusion of competence*.
3. **Cross-Modality Learning Graph:** Linking one canonical capability across OER/folder evidence, Socratic tutoring, Audio Overviews, oral defense, Mermaid diagrams, and SM-2 Flashcards creates compounding retention data that a single chat thread cannot replicate.
4. **Verified Track Ecosystem:** Once learners and educators build, fork, and share openly licensed Personal University tracks (CS, Economics, ML, Data, Languages, Certifications), the catalog itself becomes an acquisition and retention moat.

---

## 6. Recommended Execution Sequence & Validation Gates

### Milestone 1 — Flagship Product Loop (Weeks 1–6)
- Ship **Phase 1 & Phase 3 essentials** from [`personal-university-gap-analysis.md`](./personal-university-gap-analysis.md):
  1. Interactive grounded tutor + 4-tier hints + session draft persistence inside `TodaySession.vue`.
  2. Folderless creation + initial CC-licensed `open_database` OER catalog (OpenStax, MIT OCW, MDN, Wikipedia, CS50).
  3. Wire Pause/Resume/Archive, missed-session Reflow UI, and `provisionally_known` plan adaptation.
  4. Switch default Learn V2 inference routing to best-in-class open-weight models via `server/utils/ai-gateway.ts` with measured quality/cost telemetry.
- **Gate:** End-to-end cold-start user can pick *any* topic without uploading a file, complete an interactive tutored session with citations, and earn a server-scored pass at <$0.03/session COGS.

### Milestone 2 — The "Education Harness" Launch Wedge (Weeks 7–12)
- Ship the **Shared Budds Harness MCP Tool Surface** once, powering two BYO-subscription connectors:
  - **Budds Remote MCP Server (`mcp.budds.app`)** for zero-install ChatGPT & Claude web/mobile subscribers.
  - **Budds Local Companion / ACP Bridge (`npx budds-bridge` / Desktop app)** using the T3 Code pattern for local CLI/ACP providers (`codex`, `claude`, `gemini`, `opencode`, `ollama`) + live local code-lab verification, synced directly via Convex.
- Ship **BYOK** (OpenRouter OAuth PKCE + encrypted direct API keys) for web/mobile users.
- Ship **Multi-subject lifelong model** (Learner Profile, cross-subject unified weekly scheduler, 15-min Minimum Day, `Maintenance` status, Weekly Review, Misconception Register, Markdown Academic Transcript).
- Integrate billing (Stripe / Polar / LemonSqueezy) for **Free / Harness Pro ($10) / Studio ($22)**.
- **Gate:** Measure conversion from Free → Harness Pro across Local Companion vs. Remote MCP vs. BYOK vs. open-default cohorts, Day-14 retention, and average COGS per paid subscriber.

### Milestone 3 — Multimodal Studio & Track Ecosystem (Months 4–6)
- Connect Audio Overviews + Oral Teach-Back + SM-2 maintenance flashcards to Learn V2 capabilities via canonical concept IDs.
- Launch **Public Verified Tracks** (10–20 flagship "Personal University" tracks across CS, Data, Finance, Math, Writing, Cloud/DevOps) + shareable Verified Transcripts.
- Pilot **Teams & Academies** with 2–3 bootcamps or engineering teams.

---

## 7. Key Founder Decisions to Lock In Next

1. **Default Open-Weight Model Pairing:** Pick the exact initial open-weight workhorse (e.g., DeepSeek V3 / Qwen3 / Llama 4 via OpenRouter) + structured judge pairing and run a 20-session quality + cost benchmark against current `gpt-4o-mini` / `claude-sonnet-4-5`.
2. **First BYO-Subscription Connector:** Build the **shared Budds MCP tool surface** first, then decide whether **Remote MCP (`mcp.budds.app`)** (zero-install for all ChatGPT/Claude learners) or **Local Companion / ACP Bridge** (T3 Code pattern for desktop/builders + local code labs) ships first — or ship both together since they share the same Convex MCP contract.
3. **Pricing Anchor & Naming:** Validate the $10/mo Harness Pro vs. $22/mo Studio split (and whether annual pricing + student discount should launch day one).
4. **Open-Core Distribution Wedge:** Decide whether to open-source (MIT, like T3 Code) the **Budds Local Companion / ACP Bridge + MCP Server + Track Schema** to build instant developer/educator trust and GitHub distribution while monetizing the hosted Convex/Cloudflare harness & Audio Studio.
