# Personal University Starter Kit vs. Budds Learn Anything V2 — Gap Analysis & Adoption Roadmap

**Date:** 2026-12-08  
**Status:** Product & architecture research; informs Learn Anything flagship evolution  
**Source Analyzed:** `Personal_University_Starter_Kit.zip` v1.0 (6-file ChatGPT Project operating kit) compared against Budds Learn Anything V2 (`main` baseline + reconciled against `origin/dev` Phases A–E, 313 commits ahead of `main`).

> **Reconciliation Note (`main` vs. `origin/dev`):** Sections 3–4 below were initially audited against the `main` branch. Checking `origin/dev` and the active Wayfinder `#355` implementation thread reveals that **Phases A–D are already merged on `dev`** (behind default-off flags under `#642`) and **Phase E is actively in flight**:
> - **Already built on `origin/dev` (Phases B–D):** Rich Markdown + Mermaid session player (`D13/D14`), calibration shortening plans (`D7`), Learner Briefs (`D8`), formative feedback & comparison (`D10`), sealed responses & test-only delayed checks (`C`), prerequisite gating & recovery (`D5/D16`), deferred revision replacement (`D6/D17`), Void route rename (`B`).
> - **In flight on `origin/dev` (Phase E, `#772`–`#791`):** Concept Identity & cross-topic mapping (`E3/E4`), `ts-fsrs@6.0.0` FSRS-7 adaptive spaced review clock (`E5/E6` — supersedes hardcoded `1/3/7/14/30d`), 30-day multi-pass Mastery Ladder (`E7/E8`), 3-Layer Learner Model (`Knowledge / Support / Explicit Preferences` with reset/pause/disputes, `E9–E11`), and "How you're learning" / "Proof of learning" Split Notebook UI (`E12–E16`).
> - **Planned in Wayfinder `#355` (Phases F–H, accepted ADRs 0008–0016):** Step-by-step next-move planner + typed graded activities (`F`), empty-KB beginner discovery waterfall (Wikimedia/Crossref/Exa) + `T0/T1/T2` tiered provenance (`G`), and expanding maps + adaptive placement + capstones (`H`).
> - **True Remaining Delta (Not in Phases A–H):** Production activation off dark-merge flags, cross-subject unified weekly scheduling (`Active / Maintenance / Paused / Archived` portfolio tradeoffs), `START DAY` energy check & 15-min `MINIMUM DAY`, Weekly Review & Misconception Register UI, conversational Socratic tutor sidekick (`SIMPLIFY`/`DEEPER`/`H1–H4`), batch `BOOK WEEK` + `.ics` export, shareable Academic Transcript, unified Multimodal Voids (Audio Overviews / Oral Teach-Back / Flashcards wired to Concept Identity), the 4-lane Open Education Harness AI stack (Open-Weight Defaults + Local Companion/ACP Bridge + Remote MCP Server + BYOK), and Billing/Monetization. See [`education-harness-roadmap.md`](./education-harness-roadmap.md) for the integrated execution plan.

---

## 1. Executive Summary

`Personal_University_Starter_Kit.zip` and Budds Learn Anything V2 share the same core pedagogy: adult-respecting continuing education, evidence-grounded teaching, unassisted mastery checks, ≥7-day delayed retention, honest uncertainty handling, no misleading completion percentages, and no guilt/streak loops.

However, they sit at opposite ends of a product spectrum:

- **Budds Learn V2 is far ahead on enforcement, durability, and integrity.** Personal University is a ChatGPT Project prompt pack where every rule is honor-system prose and the student must manually save/re-upload `03_STUDENT_STATE.md` at `END DAY`. Budds enforces its contract in Convex with revision-pinned state machines, atomic claim-to-excerpt entailment verification, server-authoritative rubric scoring, an append-only attempt ledger, deterministic DST-safe scheduling, SSRF/rights-hardened fetching, and live Google Calendar OAuth + webhook reconciliation.
- **Personal University is far ahead on lifelong scope, conversational tutoring, and zero-friction cold start.** Budds Learn V2 currently feels like a finite, single-folder, form-based study worksheet rather than a lifelong, interactive personal university that anyone can start from zero.

Combining Personal University's **continuing-education loop, interactive Socratic tutoring, and curated open-resource cold start** with Budds' **authoritative Convex harness + multimodal Voids (Audio Overviews, RAG Chat, Mermaid diagrams, Flashcards, Quizzes)** creates a defensible **Education Harness** that neither a ChatGPT Project nor a generic AI wrapper can match.

---

## 2. What Personal University Starter Kit Contains

| File | Role in Starter Kit |
|---|---|
| `00_START_HERE.md` | ChatGPT Project setup guide, initialization prompt, daily command loop, platform limits |
| `01_PROJECT_INSTRUCTIONS.txt` | Master system instructions (academic director, interactive tutor, examiner, coach, career mentor) |
| `02_UNIVERSITY_HANDBOOK.md` | Continuing-education model (`Proposed / Active / Maintenance / Paused / Archived`), cross-domain placement, 50/25/15-min lesson engine, video & oral protocols, 4-tier hints (`H1–H4`), 0–4 mastery rubric, `1/3/7/14/30d` spacing, weekly review, calendar & career workflows |
| `03_STUDENT_STATE.md` | Manual Markdown database template (profile, enrollment registry, baseline, competencies, review queue, misconception/error register, weekly commitments, session log, career evidence, handoff) |
| `04_RESOURCE_LIBRARY.md` | Curated free open-courseware seed catalog (CS50, MIT OCW, OpenLearn, Khan Academy, 3Blue1Brown, OpenStax, MDN, The Odin Project, Full Stack Open, Purdue OWL, Learning Scientists) + anti-hallucination rules |
| `05_OPERATING_COMMANDS.md` | 33 natural-language operating commands (`START DAY`, `DEEPER`, `SIMPLIFY`, `VIDEO`, `DIAGRAM`, `PRACTICE`, `HINT`, `EXPLAIN ANSWER`, `SPEAK`, `TEST`, `MINIMUM DAY`, `WEEKLY REVIEW`, `LOCK IN`, `PAUSE`, `MAINTENANCE`, `EXPORT STATE`, etc.) |

---

## 3. Dimension-by-Dimension Gap Scorecard

| Dimension | Personal University (Zip) | Budds Learn V2 (Current Codebase) | Gap |
|---|---|---|---|
| **1. State & Pedagogical Enforcement** | Prompt honor system; manual Markdown upload every night (`END DAY`) | Convex state machines, revision pins, entailment verification, server-scored append-only ledger (`shared/learn-v2-contract.ts`, `convex/learnV2Mastery.ts`) | **Budds Ahead** |
| **2. Lifelong Multi-Subject Scope** | Indefinite enrollment (`Proposed / Active / Maintenance / Paused / Archived`), priorities, next-level proposals, explicit time tradeoffs across subjects | Single-folder `learningVoid` capped at 3–6 milestones / 6–15 objectives (`shared/learn-v2-blueprint.ts`), terminal `completed` state, isolated per-mission plans, no Pause/Resume/Archive UI | **Wide** |
| **3. Live Interactive Tutoring** | Turn-by-turn Socratic Q&A, `DEEPER`/`SIMPLIFY`/`DIAGRAM`/`VIDEO`/`PRACTICE`, 4-tier hint ladder (`H1–H4`), revise-before-rewrite, fresh equivalent problem after help | Static 6-phase text form (`app/components/learn-v2/TodaySession.vue`); binary hint + binary reveal; no in-session Q&A; `prediction`, `fadedResponse`, and `teachBack` are never sent to backend | **Critical** |
| **4. Cold-Start ("Learn Anything" from Zero)** | One-question-at-a-time intake, multi-domain placement, curated free OER seed catalog | Requires selecting an existing folder (`app/pages/app/learn/create.vue`); `open_database` lane is empty (`EvidenceDesk.vue`); web pages without HTML license markup become `locator_only` without excerpts (`server/utils/learn-v2-safe-fetch.ts`) | **Critical** |
| **5. Placement → Plan Adaptation** | Multi-domain baseline directly shapes modules and skips mastered prerequisites | 3–7 cold attempts mark `provisionally_known` (`convex/learnV2MapCalibration.ts`), but scheduler still schedules them as full `new_learning` (`convex/learnV2Plans.ts`); no debrief view | **Moderate** |
| **6. Daily Rhythm, Energy Adaptation & Reflow** | `START DAY` check-in, 15-min `MINIMUM DAY`, partial `END SESSION`, `WEEKLY REVIEW`, guilt-free restart | `/app/learn/today` loads 1 pre-scheduled session; leaving early discards local form state; `markExpiredSessionsMissed` and `reflowFutureIncomplete` exist in Convex with **no UI**; `Edit availability` hides after acceptance (`StudyRhythm.vue`) | **Wide** |
| **7. Long-Term Retention & Misconceptions** | `1, 3, 7, 14, 30d` adaptive spacing, ongoing `Maintenance`, persistent Misconception/Error Register with causes & resolution | Hardcoded `[1, 3]` + Day 7 `retained_review`; `createFollowUp` returns `null` after `retained` (`convex/learnV2Mastery.ts`); `misconceptionTags` only display once; `CapabilityShelf.vue` omits `guided`, `provisionally_known`, and `unseen` | **Moderate** |
| **8. Multimodal Pedagogy** | Diagrams, verified videos w/ active viewing, oral speaking protocol, code/portfolio artifacts | Plain `whitespace-pre-wrap` text + `<textarea>` only — completely disconnected from Budds' own Audio Overviews, Mermaid renderer, RAG Chat, Flashcards, and Quizzes | **Wide** |
| **9. Calendar & Reminders** | FreeBusy-aware `PLAN WEEK` across subjects, `BOOK WEEK`, dedicated calendar option, `.ics` fallback | Real OAuth + FreeBusy + webhook reconciliation, **but** projects only 1 session at a time on Today (`CalendarProjectionCard.vue`); `StudyRhythm` `connectCalendar` emit is unhandled; no `.ics` export; `reminderPolicies` table has no functions/UI; external moves are reject-only | **Moderate** |
| **10. Applied / Career Outcomes & Portable Record** | Primary/backup role tracks, job-description gap mapping, defensible portfolio artifacts, interview practice, readable Markdown `EXPORT STATE` | `mode: 'apply'` exists on blueprint intent, but no capstone/portfolio artifact model and no human-readable Academic Transcript (only raw GDPR JSON in `convex/dataExport.ts`) | **Missing** |

---

## 4. Concrete Code-Verified Findings in Learn V2

1. **Discarded Learner Inputs & Missing Citations in Session Void:** In `app/components/learn-v2/TodaySession.vue`, `retrieval` has no learner input, while `prediction`, `fadedResponse`, and `teachBack` are local component refs never persisted or sent to `submitMasteryAttempt`. Refreshing or leaving loses work. `claims` and `supports` returned by `getSessionContent` (`convex/learnV2SessionContent.ts`) are not rendered inline.
2. **Rights Wall for Web-First Learning:** `server/utils/learn-v2-safe-fetch.ts` and `convex/learnV2Sources.ts` only set `rightsStatus: 'permitted'` (and store a 4,000-char excerpt) when an HTML page exposes explicit license headers or `<head>` license markup (`link_license` / `html_license`), and fetched URL PDFs do not extract text. Most web pages become `rightsStatus: 'unknown'` (`locator_only`), which `convex/learnV2SessionContent.ts` rejects for web-origin evidence. Curated CC-licensed `open_database` connectors solve both cold-start discovery and legal rights compliance simultaneously.
3. **Unwired Backend Features:**
   - `paused` and `archived` transitions exist in `shared/learn-v2-contract.ts` and `convex/learnV2Lifecycle.ts`, but have no UI controls (and `useLearnV2Journey.ts` collapses `paused` into `'blocked'`).
   - `markExpiredSessionsMissed`, `markStudySessionMissed`, and `reflowFutureIncomplete` exist in `convex/learnV2Plans.ts`, with no UI calling them.
   - `open_database` exists in `convex/schema.ts` and `EvidenceDesk.vue`, with no backend connector.
   - `reminderPolicies` exists in `convex/schema.ts`, with no mutations/queries/UI.
4. **Calibration Deprioritization Unused by Scheduler:** `convex/learnV2MapCalibration.ts` writes `schedulingPriority: 'deprioritized'` for `provisionally_known`, but `buildSchedulingInput` in `convex/learnV2Plans.ts` only branches on `remediation` and schedules `provisionally_known` as full `new_learning`.
5. **Post-Retention Review Cutoff:** `createFollowUp` in `convex/learnV2Mastery.ts` returns `null` once an objective reaches `retained` (Day 7), with no Day 14 / Day 30 / maintenance tail.

---

## 5. Phased Adoption Roadmap (Fitting Budds' Architecture)

All additions preserve `ADR 0005` (additive normalized tables), `ADR 0006` (Convex authority), `ADR 0007` (evidence integrity through deletion), and `DESIGN.md` (Warm Focus, calm UI, zero gamification).

### Phase 1 — Close Existing V2 Loop Gaps & Unlock In-Session Tutoring
- **Grounded Session Tutor Sidekick:** Wire Budds' streaming RAG chat (`server/api/rag/chat.post.ts`) scoped strictly to the session's pinned `sourceSnapshotIds`. Add calm contextual controls: **Explain simpler**, **Go deeper**, **Show diagram** (reusing Budds' existing `mermaid` component), **4-tier progressive hint ladder (`H1–H4`)**, and **Try a fresh independent problem** after assisted work.
- **Resumable, Citation-Backed Session Void:** Persist session phase, draft inputs, and active duration in Convex (enabling partial `END SESSION`). Render inline `[1]` source citations from `claims`/`supports`, evaluate or debrief `retrieval`/`teachBack`, and add a revise-before-rewrite feedback turn.
- **Wire Existing Backend Commands:** Add Pause / Resume / Archive controls; wire `reflowFutureIncomplete` and post-acceptance availability editing; display all 8 mastery states + attempt history in `CapabilityShelf.vue`; honor `provisionally_known` in `buildSchedulingInput` (convert to short verification check or `optional_enrichment`).

### Phase 2 — Lifelong Multi-Subject "Personal University" Layer
- **Learner Profile (`learnLearnerProfiles`):** Store V2-wide timezone, weekly availability budget, preferred session length (15/25/50m), energy/accessibility accommodations, learning preferences, and optional applied/career target.
- **Cross-Mission Unified Scheduler & Enrollment Lifecycle:** Introduce `learnSubjects` / `priority` (`high | medium | low`) / `maintenance` status wrapping sequential bounded `learningVoid` levels. Allocate weekly availability across all `Active` subjects with explicit feasibility tradeoffs when enrolling a new subject. On completing a level, propose **Advance to Level N+1** or **Move to Maintenance** (`14d → 30d → periodic` spacing).
- **Daily Check-In, 15-Min Minimum Day, Weekly Review & Misconception Register:**
  - Upgrade `/app/learn/today` with a 1-tap time/energy check (`Full / Standard / 15-min Minimum Day`).
  - Add a deterministic **Weekly Review** card (planned vs. completed minutes, retention rate, recurring blockers, gentle load reduction after repeated misses).
  - Aggregate `masteryAttempts.misconceptionTags` into a persistent `learnMisconceptions` register surfaced in Progress and fed back into subsequent session generation.

### Phase 3 — Zero-Friction "Learn Anything From Zero"
- **Curated CC-Licensed `open_database` Connectors:** Populate the empty `open_database` lane with openly licensed, high-trust educational sources (OpenStax CC-BY, Wikipedia/Wikibooks CC-BY-SA, MIT OCW CC-BY-NC-SA, MDN CC-BY-SA, OpenLearn, CS50, Pro Git, arXiv). These cleanly satisfy `rightsStatus === 'permitted'` without burning paid web search quota.
- **Folderless Creation & Guided Conversational Intake:** Auto-create a backing folder behind the scenes when learners start from `open_database` / `web_only`. Offer an optional interactive 1-question-at-a-time scoping flow alongside `OutcomeCanvas`.
- **Active-Viewing Video Protocol:** Support verified educational video resources (via accessible transcripts/captions, never invented timestamps) with pre-watch prediction, takeaways/uncertainty check, fresh transfer task, and text fallback.

### Phase 4 — Unify Budds' Multimodal Voids & Portable Proof
- **Cross-Void Concept Graph (aligned with `docs/research/laya-jev-product-strategy.md`):**
  - **Audio Overviews + Interjections** → Listen to grounded milestone audio lectures and run **Oral Teach-Back / Speaking Practice** (`SPEAK` protocol) using Workers AI Whisper + voice interjections.
  - **Flashcards (SM-2) & Quizzes** → Auto-seed rapid 5-minute maintenance retrieval drills linked to `independent` / `retained` capabilities.
- **Applied Capstone / Portfolio Artifacts:** Extend `assessmentContract` with a defensible artifact deliverable (code, repo, essay, incident report) paired with an unassisted defense prompt ("Why X instead of Y?").
- **Calendar & Transcript Polish:** Batch **Book Week** projection, FreeBusy-aware plan previews, dedicated secondary Google Calendar option, `.ics` export fallback, and a human-readable **Academic Transcript (Markdown/PDF)** backed by Budds' verified attempt ledger.

---

## 6. Explicit Non-Goals (What Not to Adopt from the Zip)

- **No chat-managed or Markdown-file source of truth:** Convex remains authoritative for all state, mastery, schedules, and evidence.
- **No conversational bypass of mastery or entailment gates:** Tutoring chat may explain and scaffold, never directly award `independent` / `retained` status or mutate schedules.
- **No 33-command chat CLI:** Translate commands into progressive, keyboard-accessible Warm Focus UI actions.
- **No medical/clinical framing:** Keep universal adult-learner ergonomics and optional non-clinical accessibility/energy settings without clinical disclaimers or recovery framing.
