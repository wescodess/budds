# "How you're learning" and Proof of learning: design decision

Issues: [#477](https://github.com/wescodess/budds/issues/477), part of [#355](https://github.com/wescodess/budds/issues/355). Contract inputs: [#473](https://github.com/wescodess/budds/issues/473), [#474](https://github.com/wescodess/budds/issues/474), [#475](https://github.com/wescodess/budds/issues/475), [#476](https://github.com/wescodess/budds/issues/476), [ADR-0008](../../adr/0008-adapt-to-demonstrated-knowledge-not-learning-styles.md), [#363](https://github.com/wescodess/budds/issues/363), [#364](https://github.com/wescodess/budds/issues/364), [#373](https://github.com/wescodess/budds/issues/373). Approved mockup: [`approved.html`](./approved.html).

**Chosen:** Concept 2 — Split Notebook (Index + Reading Desk) (round 1, [`approved.html`](./approved.html)). Renders a calm two-pane notebook workspace inside the Budds shell: a left index column separating **Demonstrated knowledge** concepts from **Adaptation & controls** (**Support Budds noticed** and **Preferences & Model controls**), paired with a focused right reading desk that shows one concept's mastery ladder, evidence summary, side-by-side Proof of learning, and inline consequence panels — or the dedicated Support or Preferences pane — without mixing layers. Collapses cleanly into a stacked single-column flow at narrow and `390px` phone widths.

**Rejected (round 1):** [Concept 1 — Study Journal](./rejected-1-study-journal.html), [Concept 3 — Two Rooms](./rejected-1-two-rooms.html), [Concept 4 — Evidence Ledger + Drawer](./rejected-1-evidence-ledger-drawer.html), [Concept 5 — Proof-First Chronicle](./rejected-1-proof-first-chronicle.html).

**Approval:** Round 1, Concept 2 — Split Notebook (Index + Reading Desk), explicitly approved by the owner after reviewing dark desktop, light desktop, and dark `390px` phone previews. Exact owner words: `"2"` followed by `"satisfied"`.

**Date:** 2026-12-08

## Contract summary

### Three-layer separation
The surface keeps all three Learner Model layers visibly and structurally distinct:

1. **Layer 1 — Knowledge (Demonstrated knowledge):** Objective-level mastery ladder, verified check basis, recency/staleness state, Knowledge estimate (`Ready`, `Mixed`, `Sparse`, `Stale`, `Unknown`), and Proof of learning. Driven solely by accepted, unassisted evidence backed by T0 sources.
2. **Layer 2 — Support observations ("What support Budds noticed"):** Factual observations from recent instructional steps (up to 8 per concept in 30 days) covering pre-seal help used, recurring error patterns across verified checks, and diagnostic-only confidence calibration. Used solely for optional scaffolding; never alters authoritative mastery and never infers or labels a learning style.
3. **Layer 3 — Explicit preferences & Learner Model controls:** Learner-controlled choices (Representation, Instructional pace, Example interests up to 3 entries of at most 120 characters for teaching analogies only) plus model-level controls. Content fit picks the default format, Knowledge and Support shape optional help, and Preferences break ties when content fit allows — never skipping retrieval checks or altering grading.

### Objective-level mastery ladder
- Displays objective-level rungs only: `Unseen`, `Practising`, `Independent`, `Retained`, plus `Needs review` when an authoritative rung is revoked by a valid unassisted failure (showing exact re-establishment criteria, e.g., 3 fresh unseen passes with the 3rd after 24 hours).
- `Mastered` is milestone-only and reserved for Phase H — it must not appear as an objective-level rung on this surface.

### Permitted learner controls and inline consequences
Every mutating or disputing control opens an inline consequence strip (never a surprise side effect or silent state jump) explaining exact scope before confirmation:

- **Edit preferences:** Representation, Instructional pace, and Example interests (add/remove, max 3, max 120 chars; kept out of assessment prompts, scoring, and public search).
- **Disable vs. Clear preference:** Disabling keeps the saved value for later while stopping its use in future lessons; Clearing erases it from the profile and schedules removal from dependent teaching copies without touching Knowledge history or the mastery ladder.
- **Clear Support observations:** Starts a fresh Support reset epoch for future scaffolding while leaving sealed work, Proof of learning, and the mastery ladder intact.
- **Clear Knowledge estimates:** Starts a fresh observation epoch for derived teaching estimates while leaving authoritative mastery rungs and sealed responses intact.
- **Pause personalization (disable Learner Model):** Stops new Model ingestion and removes Model context from future lessons; re-enabling starts a fresh epoch with no catch-up and reuses only active explicit preferences, leaving past work and mastery rungs unchanged.
- **Request fresh / unassisted check:** Queues an optional unseen check (respecting the 24-hour teaching gap where applicable) and states clearly that a valid failure moves a concept to `Needs review` and requesting a check never changes a rung until passed unassisted.
- **Check concept mapping:** Flags a concept association for review; remapping invalidates the old link immediately and replays eligible evidence without creating new results.
- **Dispute & Withdraw dispute:** Opening a dispute withholds Knowledge and Support context for that concept while open; withdrawing returns the record to normal replay. Disputing a failure never strengthens remaining evidence or grants mastery.

### Proof of learning & honest unavailable states
- Shows only the learner's own permitted sealed cold response alongside a later unassisted, sealed delayed check response (plus a plain "What changed" summary when both exist).
- Renders explicit, honest unavailable and sparse states instead of fabricated comparisons or empty placeholders:
  - **Sparse / cold-only:** Explains that the sealed cold response is saved and side-by-side comparison appears after a later unassisted delayed check on an unseen case.
  - **Stale & purged text:** Explains that written response text was purged under retention settings while the verified pass remains on the ladder and age marks the Knowledge estimate `Stale` without recording a failure.
  - **Open check (`Check open`):** Pauses Proof of learning while an unsealed check is open so prior responses stay hidden until submission, with a direct `Go to open check` action.
  - **Open dispute (`Unavailable · Disputed`):** Withholds Knowledge and Support model context while the dispute is open and offers `Withdraw dispute`.
  - **Source removed (`Source removed`):** Notes that evidence depending on a withdrawn backing source is excluded until re-verified against an accepted T0 source.
  - **Model-assisted only (`Unknown · No T0 source`):** Explains that model knowledge supports exploration only and cannot back mastery checks or Proof of learning until a T0 source is added and accepted.

### Hard guardrails and rollout boundary
- **Zero learning-style labels:** Never categorize learners by VARK or any inferred learning style.
- **Zero mastery percentages or gain scores:** Never render numeric mastery percentages, progress-bar percentages, or synthetic gain/delta scores.
- **Zero manual mastery grants:** No edit, clear, reset, remap, or dispute action may ever grant mastery or make remaining evidence stronger.
- **Zero assessment leakage:** Never display held-out answer keys, private rubrics, or sibling assessment forms.
- **Dark-merge / zero production activation boundary:** Implementation ships behind the Phase E dark-merge feature boundary with zero production activation until explicitly gated and enabled.

### Design system rules
- Semantic tokens only (`--background`, `--card`, `--border`, `--foreground`, `--muted-foreground`, `--primary`, `--primary-foreground`, `--learn-success`, `--learn-attention`, `--learn-error`, `--learn-focus-ring`), preserving dark and light parity and WCAG AA contrast.
- No raw hex or Tailwind palette overrides, no gradients, no drop shadows, no blur/glass, no `uppercase tracking-*` eyebrows, `min-h-11` interactive touch targets, and `prefers-reduced-motion` safe.

## Building it

Read this file and [`approved.html`](./approved.html) before writing UI code. After building, verify dark and light themes across desktop and `390px` phone widths across all populated, unavailable, sparse, and inline-consequence states, and run the Design Climb [fidelity mode](../climb.md#fidelity-and-revamp-rounds) against `approved.html`.
