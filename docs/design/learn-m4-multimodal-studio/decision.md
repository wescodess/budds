# M4-05C Multimodal Studio Void UI: design decision

Track: Milestone M4 (`M4-05C` — Multimodal Studio Void UI: Audio-Synced Concept Brief, Visual Slide Guide, and Ungraded Maintenance Drill / Flashcards). Slug: `learn-m4-multimodal-studio`. Approved mockup: [`approved.html`](./approved.html) (byte-identical copy of `01-quiet-void-folio.html` from Round 1).

**Chosen:** Round 1 — **Concept 1 (`Quiet Void Folio`, [`approved.html`](./approved.html))** — centered `780px` single-column framed Void sheet with an inline 3-artifact switch (`Audio Brief`, `Slide Guide`, `Maintenance Drill`), a bounded auto-scrolling synced transcript viewport, and a docked lower transport/navigation strip. Preserves a calm, identical single-column study grammar across desktop (`1200px`) and mobile (`390px`/`320px`) while keeping `T0`/`T1`/`T2` provenance, Studio monthly audio quota status, Learn Standard `#20` ungraded boundaries, and fail-closed rights suppression legible without dashboard chrome.

**Rejected (Round 1):**
- [Concept 2 — Reading-Desk Split](./rejected-1-reading-desk-split.html) (`02-reading-desk-split.html`): Asymmetric `1180px` (`1.55fr / 372px`) two-column reading desk pairing the primary artifact stage with a right-hand transcript, speaker-notes, and provenance rail; keeps reference context beside the stage on wide desktops, but splits visual attention horizontally and shifts mental models when collapsing below `960px`.
- [Concept 3 — Editorial Studio Timeline](./rejected-2-editorial-studio-timeline.html) (`03-editorial-studio-timeline.html`): `960px` vertical timeline spine pairing a `192px` left timestamp/chapter margin with stacked study cells; reads calmly like an annotated editorial essay, but lengthens vertical scroll travel and alters layout grammar below `780px` compared to the bounded Folio sheet.
- [Concept 4 — Focus Stage + Companion Drawer](./rejected-3-focus-stage-companion-drawer.html) (`04-focus-stage-companion-drawer.html`): Centered `820px` presentation stage (`1120px` shell) paired with an on-demand Companion drawer for synced transcript, speaker notes, and citations; reduces on-screen density during playback, but hides live transcript cues and provenance inspection behind an extra drawer toggle.
- [Concept 5 — Workbench Index & Artifact Reader](./rejected-4-workbench-index-reader.html) (`05-workbench-index-reader.html`): `1240px` workbench shell pairing a `272px` persistent left outline/index sidebar with a `740px` reader pane; makes jumping across chapters, slides, and drill cards direct on desktop, but widens the workspace footprint and feels heavier than Budds' quiet Void study room before stacking below `860px`.

**Approval:**
- **Approval path:** `standing 10-min owner-authorized ED auto-approval after +4m/+8m nudges` (issued by the Executive Director under the standing `2026-12-14` policy with no owner override — NOT orchestrator self-approval).
- **Approval rationale (`2026-12-15`):** Concept 1 (`Quiet Void Folio`) selected as the clearest match to Budds' quiet Void sheet grammar (`780px` single-column parity with `learn-m4-interactive-microlabs`), keeping the synced transcript bounded, controls docked, and all quota/entitlement/rights-suppression states clear across desktop and mobile without multi-column reflow shifts.

**Date:** 2026-12-15

**Model routing & verification note:** Generated on `antigravity / gemini-4-neon` (`thought_level: "xhigh"`) under the active temporary Opus-OFF override following the 5-Point Neon Opus-Bar Protocol (while `claude-opus-5-5` remains temporarily OFF until owner re-enablement). Completed visual inspection and self-critique polish pass with **`61 / 61` Playwright + `@axe-core/playwright` (WCAG 2.1/2.2 AA) + `checkLayout()`** checks passing across desktop (`1200px`), mobile (`390px` / `320px`), Dark and Light themes, all 3 Studio artifacts (`Audio Brief`, `Slide Guide`, `Maintenance Drill`), all 3 provenance tiers (`T0`/`T1`/`T2`), and all 4 Studio lifecycle states (`studio_active`, `quota_exceeded`, `pending_access`, `withdrawn_suppressed`), with `0` WCAG AA, `100vh`/`100dvh`, raw-hex, horizontal-overflow, or console violations.

## Implementation contract notes (`M4-05C`)

### Production scope & architecture
- **Target paths:** Implement production UI under `app/**` and component/interaction tests under `tests/component/learn/**`, wired to the registered M4-05A/M4-05B Multimodal Studio backend endpoints (zero stubbed-only proof).
- **Default-off capability gating:** Gate the entire Multimodal Studio Void surface behind its default-off capability flag with zero off-mode bundle (`dist/_nuxt/`), `precomputed.mjs`, SSR `<link rel="prefetch">`, or ordinary-route registration leakage.
- **Review routing (Option A+):** Routine UI / frontend feature PR — verify via `20/20` green hosted CI + Stage 0 fresh read-only `antigravity / gemini-4-neon @ high` Pre-Review first, followed by single-model primary Codex review on `codex / gpt-6.3-astra @ medium` (`<= 40`-step soft ceiling, unless the PR touches auth or `#20` backend boundaries).

### Quiet Void Folio layout & 3-artifact switcher
- **Centered `780px` single-column framed Void sheet:** Preserves one consistent visual hierarchy and interaction model across desktop (`1200px`) and mobile (`390px` / `320px`), avoiding `100vh`/`100dvh` viewport traps and horizontal overflow.
- **Inline 3-artifact switch:** Switches cleanly inside the Folio header between:
  1. **Audio-Synced Concept Brief (`Audio Brief`):** Two-host grounded walkthrough with chapter navigation chips, live time readout (`tabular-nums`), a bounded synced transcript viewport (auto-scrolling active cue row with click-to-seek and inline source citation badges), and a docked lower audio transport strip (play/pause, seek scrubber, playback speed `0.75x`–`1.75x`).
  2. **Visual Slide Guide (`Slide Guide`):** Focused slide stage with structured visual/diagram content, expandable or inline speaker notes, provenance citations, and docked lower slide prev/next navigation strip.
  3. **Ungraded Maintenance Drill (`Maintenance Drill`):** Calm SM-2 spaced-review flashcard deck for retained concepts with reveal-explanation flow, self-rating controls, completion summary, and restart control — explicitly updating review dates without altering mastery grades.
- **Focus retention:** Preserve keyboard focus cleanly across artifact switches, chapter/slide/card navigation, theme toggles, and async state transitions, with `>= 44px` interactive touch targets.

### Provenance, Studio quota, pending-access gating, `#20` isolation & fail-closed suppression
- **`T0` / `T1` / `T2` provenance pills:** Always surface the live provenance tier (`T0 · Source-checked`, `T1 · Attributed web`, `T2 · Not source-checked`) and grounded source attribution/excerpts when `T0`/`T1` sources are present, and clear non-source-checked disclosure when `T2`.
- **Studio monthly audio quota & `checkingAccess` CTA gating:**
  - **`studio_active`:** Displays server-confirmed remaining monthly Studio audio allowance (e.g., `84 / 120 min`) and enables playback controls.
  - **`quota_exceeded` (`0 / 120 min`):** Disables audio playback generation/CTA truthfully with a clear attention banner while keeping the synced transcript, Slide Guide, and Maintenance Drill accessible.
  - **`pending_access` (`checkingAccess`):** Keeps gated playback/generation CTAs strictly disabled (`disabled` + `aria-disabled="true"`) until server-verified Studio tier entitlement resolves (never enabling premature actions ahead of server confirmation).
- **Strict Learn Standard `#20` ungraded boundary:** Always render the explicit ungraded notice (`Ungraded study studio · Does not award mastery`, `graded: false`, `awardsMastery: false`). Answer keys, rubrics, grading criteria, weights, tolerance rules, and mastery mutation pathways must never enter Multimodal Studio client state, UI, transcripts, slides, or maintenance drill cards.
- **Fail-closed Canonical Rights-Withdrawal Suppression (`withdrawn_suppressed`):** When any backing source is withdrawn or suppressed, immediately replace the active artifact with the fail-closed suppression state (`role="alert"`) and ensure zero source-derived audio playback, summaries, transcripts, slides, diagrams, speaker notes, citations, drill prompts, explanations, or quotations remain rendered or retained in client state.

### Visual tokens & theme parity
- **Warm Focus semantic tokens only:** Compose exclusively from Budds semantic tokens (`--background`, `--card`, `--border`, `--input`, `--foreground`, `--muted-foreground`, `--primary`, `--primary-foreground`, and semantic status/tone tokens) with full Dark and Light parity, zero raw hardcoded hex values, and WCAG 2.1/2.2 AA contrast.

## Building it

Before writing any UI code for M4-05C (`app/**` + `tests/component/learn/**`), the implementer must read this file (`decision.md`), [`approved.html`](./approved.html), `DESIGN.md`, and `docs/agents/neon-dev-guardrails.md`. Verify Dark and Light themes across desktop (`1200px`), `390px`, and `320px` viewports across all 3 artifacts (`Audio Brief`, `Slide Guide`, `Maintenance Drill`), all 3 provenance tiers (`T0`/`T1`/`T2`), and all 4 lifecycle states (`studio_active`, `quota_exceeded`, `pending_access`, `withdrawn_suppressed`), confirm zero off-mode bundle/SSR leakage, and run the Design Climb [fidelity mode](../climb.md#modes) against `approved.html`.
