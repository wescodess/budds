# M4-03 / M4-04C Interactive Tier 2 Micro-Labs & Credential-Free Code Sandbox UI: design decision

Track: Milestone M4 (`M4-03` / `M4-04C` — Interactive Tier 2 Micro-Labs & Credential-Free Code Sandbox UI). Approved mockup: [`approved.html`](./approved.html) (byte-identical copy of `02-quiet-void-sheet.html` from Round 1).

**Chosen:** Round 1 — **Concept 2 (`Quiet Void Sheet`, [`approved.html`](./approved.html))** — strict single-column `780px` Void sheet with inline accessible table/transcript/seed-table toggle in the frame header and docked bottom instrument & console strip, maximizing calm and providing an identical single-column mental model across desktop (`1200px`) and mobile (`390px`/`320px`).

**Rejected (Round 1):**
- [Concept 1 — Two-Column Lab Bench](./rejected-1-two-column-lab-bench.html) (`01-two-column-lab-bench.html`): Asymmetric `1.48fr / 412px` two-column bench pairing the live stage with a right-hand control & telemetry column; keeps controls beside the canvas on wide desktops, but splits visual focus and shifts mental models when collapsing below `900px`.
- [Concept 3 — Left Instrument Rail](./rejected-1-left-instrument-rail.html) (`03-left-instrument-rail.html`): `320px` left sidebar instrument rail (`1240px` shell) with active-indicator navigation for steps and WASM runtimes beside the main stage; feels familiar for technical instrumentation, but widens the workspace footprint and splits attention horizontally before stacking on mobile.
- [Concept 4 — Horizontal Workbench Deck](./rejected-1-horizontal-workbench-deck.html) (`04-horizontal-workbench-deck.html`): Three-tier `1120px` horizontal workbench stack (panoramic upper stage, bridging command bar, and lower readout/output deck); gives wide panoramic plots and code panes, but adds vertical band chrome and wider eye-travel compared to the calm centered Void sheet.
- [Concept 5 — Guided Exploration Notebook](./rejected-1-guided-exploration-notebook.html) (`05-guided-exploration-notebook.html`): Hairline editorial notebook (`1020px`) pairing `204px` left marginalia labels with stacked active cells; reads smoothly like a computational essay, but stretches vertically and shifts layout grammar between desktop marginalia columns and mobile stacking.

**Approval:**
- **Approval path:** `explicit owner selection` (Round 1, no follow-up rounds required).
- **Exact owner words (`2026-12-15`):** `"2"`.

**Date:** 2026-12-15

**Model routing note:** Generated on `antigravity / gemini-4-neon` (`thought_level: "xhigh"`) under the active temporary Opus-OFF override with the 5-Point Neon Opus-Bar Protocol; verified across `100 / 100` Playwright + `@axe-core/playwright` + Budds checks (`1200px`/`390px`/`320px`, Dark/Light, all 4 lab modes, all 3 WASM runtimes, all 3 provenance tiers, all 5 lifecycle states) with `0` WCAG AA / `#20` / `100vh` / horizontal-overflow / console violations.

## Implementation contract notes

### Quiet Single-Column Void Sheet & Docked Instrument Strip
- **Single-column `780px` Void sheet:** Centers the interactive lab inside a calm framed single-column sheet that preserves an identical reading and interaction mental model across desktop (`1200px`) and mobile (`390px` / `320px`) viewports without multi-column reflow surprises.
- **Inline accessible table / transcript / seed-table toggle:** Lives directly in the lab frame header so learners and screen-reader users can inspect structured numeric tables, step transcripts, or read-only SQLite seed tables inline without leaving the active stage.
- **Docked bottom instrument & console strip:** Anchors parameter sliders, step controls, simulation controls, runtime switcher, execution actions, and console output cleanly beneath the live visual stage inside the same unified frame.

### Four Interactive Lab Engines & Three Credential-Free Local WASM Runtimes
- **`Curve Slider Plotter`:** Responsive SVG plot with synchronized numeric readouts, interactive sliders (`>= 44px` touch target height), and inline accessible data table toggle.
- **`Algorithm Stepper`:** Step-by-step graph/state visualization with state diff key-value ledger, deterministic step controls, and inline accessible step transcript toggle.
- **`Probability Simulator`:** Interactive distribution/trial controls with live empirical vs. theoretical comparison and accessible tabular summary.
- **`Credential-Free Code Sandbox`:** Supports all 3 local browser WASM runtimes with zero outbound network access and zero user credentials:
  - **Python (`Pyodide`):** Local in-browser Python execution with bounded stdout/stderr console output and timeout/truncation handling.
  - **SQLite (`WASM`):** Read-only seed table inspection toggle and local SQL query execution returning structured accessible result tables.
  - **JS Sandbox:** Isolated local JavaScript execution with bounded console output and deterministic reset.

### Ungraded Boundary, Provenance, Rights-Withdrawal & Learn Standard `#20` Isolation
- **Explicit ungraded & sandbox disclosure:** Always renders the `Ungraded interactive lab` boundary (`graded: false`, `awardsMastery: false`), the live `T0 / T1 / T2` provenance pill, and the local zero-network sandbox badge.
- **Fail-closed `Rights-Withdrawn Suppressed` state:** Immediately clears all code, seed tables, and execution output when underlying source rights are withdrawn or suppressed, alongside explicit `Active ready`, `Running / Booting`, `Timeout / Truncated error`, and `Empty / Unavailable` lifecycle states.
- **Learn Standard `#20` strict isolation:** Answer keys, rubrics, grading criteria, weights, tolerance rules, and mastery signals never enter the micro-lab UI, client state, or accessible fallbacks.

### Visual Tokens, Accessibility, Capability Gating & Fidelity Verification
- **Warm Focus semantic tokens only:** Uses Budds semantic tokens (`--background`, `--card`, `--border`, `--input`, `--foreground`, `--muted-foreground`, `--primary`, `--primary-foreground`, and semantic status tokens) with zero raw hardcoded hex values, zero `100vh`/`100dvh` viewport traps, and WCAG 2.1 AA contrast across Dark and Light themes.
- **Default-off capability gating:** All M4-03 / M4-04C interactive micro-lab and code sandbox surfaces remain gated behind default-off capability flags with zero off-mode bundle or SSR prefetch leakage.

## Building it

Before writing any UI code for M4-03 / M4-04C interactive micro-labs or the credential-free code sandbox, the implementer must read this file (`decision.md`), [`approved.html`](./approved.html), and the governing M4 Pre-Build Spec Audit invariants. Verify Dark and Light themes across desktop (`1200px`), `390px`, and `320px` viewports across all 4 lab engines, all 3 WASM runtimes, all 3 provenance tiers (`T0`/`T1`/`T2`), and all 5 lifecycle states (including fail-closed `Rights-Withdrawn Suppressed` clearing all code/seed/output), then run the Design Climb [fidelity mode](../climb.md#modes) against `approved.html`.
