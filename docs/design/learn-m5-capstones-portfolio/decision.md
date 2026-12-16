# M5 Applied Capstones & Verifiable Competence Portfolio: design decision

Track: Milestone M5 (`M5` — Applied Capstones & Verifiable Competence Portfolio: deliverable attachment, local `budds-bridge` observation record, Phase C sealed unassisted defense handoff, and Verifiable Competence Links). Slug: `learn-m5-capstones-portfolio`. Approved mockup: [`approved.html`](./approved.html) (byte-identical copy of `concept-1-quiet-capstone-folio.html` from Round 1).

**Chosen:** Round 1 — **Concept 1 (`Quiet Capstone Folio`, [`approved.html`](./approved.html))** — centered `780px` single-column framed Void sheet with a compact 5-stage capstone lifecycle rail, an inline 3-station switcher (`1. Apply & attach`, `2. Sealed defense`, `3. Competence link`), a unified folio frame, and a docked lower action strip. Provides direct continuity with Budds' approved M4 Quiet Void Sheet / Quiet Void Folio grammar (`learn-m4-interactive-microlabs` and `learn-m4-multimodal-studio`) and preserves clear desktop (`1200px`) and mobile (`390px`/`320px`) parity across all 5 authoritative capstone lifecycle states (`bridge_recorded`, `awarded_verified`, `defense_handoff`, `revoked_withdrawn`, `empty_unstarted`) plus worst-case stress & pending-access (`checkingAccess`) gating without dashboard chrome or multi-column reflow shifts.

**Rejected (Round 1):**
- [Concept 2 — Split Portfolio Desk](./rejected-1-split-portfolio-desk.html) (`concept-2-split-portfolio-desk.html`): Multi-column portfolio workspace pairing a persistent left sidebar and capstone/prerequisite index rail with a `720px` focused reading and action desk; surfaces sibling capstones and Phase E prerequisites simultaneously on wide screens, but introduces heavier workspace chrome and switches interaction models when the left rails collapse into a mobile toggle panel below `1020px`.
- [Concept 3 — Editorial Dossier Spine](./rejected-1-editorial-dossier-spine.html) (`concept-3-editorial-dossier-spine.html`): `960px` vertical editorial dossier pairing a `212px` left step/margin spine with stacked full-page deliverable, defense, and verification bands; reads calmly like a published monograph, but increases vertical scroll distance across lifecycle stages and shifts grid grammar below `820px` compared to the bounded Folio sheet.
- [Concept 4 — Dual-Horizon Defense & Verifier Workbench](./rejected-1-dual-horizon-workbench.html) (`concept-4-dual-horizon-workbench.html`): `1180px` asymmetric two-column workbench (`1.32fr / 356px–432px`) pairing the private capstone workflow on the left with a persistent live Public Verification Mirror card on the right; clarifies public-vs-private disclosure side by side on desktop, but splits visual focus horizontally and stacks awkwardly below `980px`.
- [Concept 5 — Void Stage + Slide-Over Verification Sheet](./rejected-1-void-stage-verifier-drawer.html) (`concept-5-void-stage-verifier-drawer.html`): Centered `720px` Void stage paired with a collapsible navigation sidebar and an on-demand `464px` slide-over right Verification Sheet drawer; keeps the primary stage uncluttered, but hides public-link inspection, revocation controls, and disclosure boundaries behind an extra drawer toggle and drops desktop sidebar affordances below `900px`.

**Approval:**
- **Approval path:** `standing 10-min owner-authorized ED auto-approval after +4m/+8m nudges` (issued by the Executive Director under the standing `2026-12-14` policy with no owner override — NOT orchestrator self-approval).
- **Exact approval wording (verbatim):**
  > Approved Concept 1 (Quiet Capstone Folio) under the owner's standing 10-minute UI auto-approval policy (no override after +4m/+8m nudges) for direct continuity with Budds' approved M4 Quiet Void Sheet / Quiet Void Folio grammar and clear desktop/mobile parity across all 5 authoritative capstone lifecycle states.

**Date:** 2026-12-15

**Model routing & verification note:** Generated on `antigravity / gemini-4-neon` (`thought_level: "xhigh"`) under the active temporary Opus-OFF override following the 5-Point Neon Opus-Bar Protocol (while `claude-opus-5-5` remains temporarily OFF until owner re-enablement). All 5 HTML mockups are self-contained, use Warm Focus semantic `oklch(...)` tokens only (zero raw hardcoded CSS hex values), avoid `100vh`/`100dvh` viewport traps (`min-height: 760px` / content-driven heights), preserve Dark and Light theme parity across desktop and mobile viewports, and contain zero embedded credentials, emails, or external binary assets.

## Locked implementation inputs & M5 Pre-Build Spec Audit invariants

### Production scope, gating & review routing
- **Default-off capability gating:** Gate the entire M5 Applied Capstones & Verifiable Competence Portfolio surface (learner views, mutations/queries, and public verification routes) behind default-off capability flags with zero off-mode bundle (`dist/_nuxt/`), `precomputed.mjs`, SSR `<link rel="prefetch">`, or ordinary-route registration leakage.
- **Target paths & real entrypoint proof:** Implement production UI under `app/**` and component/interaction tests under `tests/component/learn/**`, wired cleanly to registered M5 Convex/HTTP endpoints (zero stubbed-only proof, full `G-01`..`G-08` compliance).
- **Review routing (Option A+ "Precision Astra"):** Follow the Option A+ risk matrix — `1× codex / gpt-6.3-astra @ high` for backend/security/signing/public-verifier/Learn `#20` PRs and `1× codex / gpt-6.3-astra @ medium` for routine frontend UI PRs, strictly after `20/20` green hosted CI + Stage 0 fresh read-only `antigravity / gemini-4-neon @ high` Pre-Review. This approval-record PR itself is a `0`-Codex docs/design-approval PR.

### Quiet Capstone Folio layout & 5 authoritative lifecycle states
- **Centered `780px` single-column framed Void sheet:** Preserves one consistent visual hierarchy and interaction model across desktop (`1200px`) and mobile (`390px` / `320px`) with zero `100vh`/`100dvh` viewport traps (`min-height: 760px` / content-driven heights) and zero horizontal overflow.
- **Inline 3-station switcher & docked lower action strip:** Organizes the learner journey cleanly across:
  1. **`1. Apply & attach`:** Deliverable selector (pinned GitHub repository commit + digest, technical tradeoff writeup, and optional local `budds-bridge` run observation) plus collapsible Phase E `Retained` prerequisite summary (`T0` citations) and docked progression CTA.
  2. **`2. Sealed defense`:** Phase C sealed unassisted conceptual defense handoff ("Why did you choose X over Y?") documenting Learn Standard `#20` isolation rules and recorded independent server-scored verdict once completed.
  3. **`3. Competence link`:** Owner controls for issuing, copying, or revoking opaque public verification links alongside the exact live Public Verifier sheet preview showing exposed vs. withheld fields.
- **5 authoritative capstone lifecycle states (+ pending-access stress state):**
  1. **`bridge_recorded`:** Deliverable and optional local `budds-bridge` run recorded (`awardsMastery: false`); gates mastery behind sealed unassisted defense.
  2. **`defense_handoff`:** Phase C sealed unassisted defense room entry (`Learn Standard #20`: external assistance physically disconnected; zero rubrics or answer keys).
  3. **`awarded_verified`:** Server-scored unassisted defense passed + Phase E Mastery Ladder prerequisites `Retained`; active opaque public verification link available.
  4. **`revoked_withdrawn`:** Fail-closed revocation / canonical rights-withdrawal state (`role="alert"`) immediately blocking public verification and disclosing zero private or source-derived content.
  5. **`empty_unstarted`:** Clean initial state when Phase E `Retained` prerequisites are met and no capstone deliverable has been attached yet.
  - **Pending access (`checkingAccess`):** Keeps gated progression, defense-entry, and link-management CTAs strictly disabled (`disabled` + `aria-disabled="true"`) until server-confirmed access resolves, preserving keyboard focus across station/state swaps with `>= 44px` interactive touch targets.

### Authoritative mastery, `#20` isolation & Verifiable Competence Link invariants
- **`budds-bridge` local checks strictly `awardsMastery: false`:** Local workstation test/benchmark observations submitted via `budds-bridge` are learner-supplied evidence only (`awardsMastery: false`). They must never self-award mastery, bypass independent server scoring, or substitute for sealed unassisted defense.
- **Phase C sealed unassisted defense + Phase E Mastery Ladder qualification required for award:** Awarding a capstone requires both (a) server-verified Phase E Mastery Ladder prerequisite qualification (`Retained`) and (b) passing a Phase C sealed unassisted conceptual defense where external tutors, Remote MCP (`mcp.budds.app`), `budds-bridge` agents, and hints are physically disconnected and zero answer keys, rubrics, or grading criteria are ever exposed (`Learn Standard #20`).
- **Verifiable Competence Links (versioned asymmetric signing + live fail-closed authority):**
  - Public links use opaque tokens backed by **versioned asymmetric cryptographic signing** and a cryptographic commitment digest.
  - Every verification read executes a **live server authority re-check** (never trusting static/cached tokens alone): withdrawn backing sources, revoked links, or deleted learner accounts **fail closed** immediately.
  - **Zero PII, private-source, or rubric leakage:** Public verifier responses expose strictly an allowlisted minimal payload (immutable server-approved capability label, live milestone verification status, high-level verification basis, cryptographic commitment digest, issue date, and expiry). Zero PII (name, account ID, email), zero repository files/commits/writeup text, zero private knowledge-base sources/notes, and zero defense prompts, transcripts, rubrics, or answer keys may ever leak.

### Visual tokens & theme parity
- **Warm Focus semantic `oklch(...)` tokens only:** Compose exclusively from Budds semantic `oklch(...)` tokens (`--background`, `--card`, `--border`, `--input`, `--foreground`, `--muted-foreground`, `--primary`, `--primary-foreground`, and semantic status/tone tokens) with full Dark and Light parity, zero raw hardcoded hex values, zero `100vh`/`100dvh`, and WCAG 2.1/2.2 AA contrast.

## Building it

Before writing any UI code for M5 Applied Capstones & Verifiable Competence Portfolio (`app/**` + `tests/component/learn/**`), the implementer must read this file (`decision.md`), [`approved.html`](./approved.html), `DESIGN.md`, and `docs/agents/neon-dev-guardrails.md`. Verify Dark and Light themes across desktop (`1200px`), `390px`, and `320px` viewports across all 5 authoritative capstone lifecycle states (`bridge_recorded`, `awarded_verified`, `defense_handoff`, `revoked_withdrawn`, `empty_unstarted`) plus `checkingAccess` / worst-case states, confirm zero off-mode bundle/SSR leakage, enforce all locked M5 Pre-Build Spec Audit invariants above, and run the Design Climb [fidelity mode](../climb.md#modes) against `approved.html`.
