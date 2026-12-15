# Phase F First Graded Activities in Today (#649): design decision

Track: Phase F / Milestone M4 (`#649` — *"F: How should learners answer and review the first graded activities?"*, resolving the learner-facing part of the [first graded activities decision](https://github.com/wescodess/budds/issues/480#issuecomment-7385469944) for Today). Approved mockup: [`approved.html`](./approved.html) (byte-identical copy of `02-two-column-study-bench.html` from Round 1).

**Chosen:** Round 1 — Concept 2 (`Two-Column Study Bench`, [`approved.html`](./approved.html)). Extends Budds' owner-approved asymmetric editorial grammar ([`learn-m2-in-session-tutor`](../learn-m2-in-session-tutor/decision.md) *Margin Companion* and [`learn-m2-daily-loop`](../learn-m2-daily-loop/decision.md) *Split-Horizon Desk*) with a stable Left Reading Sheet (structured stimulus observation table + delivered question prompt) paired with a dedicated Right Action & Verdict Bench separated by a `border-left` hairline. Learners read on the left and commit/review on the right without losing stimulus values or declared units during entry or post-seal feedback.

**Rejected (Round 1):**
- [Concept 1 — Quiet Desk Sheet](./rejected-1-quiet-desk-sheet.html) (`01-quiet-desk-sheet.html`): Clean single-column `720px` Void drop-in, but required expanding a collapsible `"View delivered question"` fold to re-read stimulus values alongside post-seal conceptual feedback.
- [Concept 3 — Editorial Reading Spine](./rejected-1-editorial-reading-spine.html) (`03-editorial-reading-spine.html`): Quiet borderless manuscript with left vertical session spine and two-beat pre-seal confirmation, but added an extra click before sealing and offered less visual enclosure than a structured bench.
- [Concept 4 — Focused Check Room](./rejected-1-focused-check-room.html) (`04-focused-check-room.html`): Distraction-stripped centered stage with persistent Bottom Commitment Bar and `2×2` option tiles, but `2×2` tiles could create vertical imbalance on uneven option lengths and the anchored bottom dock added extra chrome.
- [Concept 5 — Progressive Ledger Stack](./rejected-1-progressive-ledger-stack.html) (`05-progressive-ledger-stack.html`): Append-only chronological Today trail on a left status node rail, but produced a taller stacked scroll view after scoring compared to side-by-side stimulus and verdict panes.

**Approval:**
- **Approval path:** `explicit owner selection` (Round 1, no follow-up rounds required).
- **Exact owner words (`2026-12-15`):** `"2"`.

**Date:** 2026-12-15

**Model routing note:** Generated on `antigravity / gemini-4-neon` (`thought_level: "xhigh"`) under the active temporary Opus-OFF override with the 5-Point Neon Opus-Bar Protocol; verified across `80` Playwright + `@axe-core/playwright` + Budds `checkPage` renders (`1200px`/`390px`/`320px`, Dark/Light, `Standard`/`Test-only`, Single-choice/Numeric, all 9 lifecycle & recovery states) with `0` WCAG AA / `#20` / horizontal-overflow / `100vh` violations and a completed visual self-critique polish pass.

## Implementation contract notes

### Asymmetric Two-Column Study Bench for Single-Choice & Numeric Graded Activities
- **Left Reading Sheet (58% desktop, stacks cleanly below `880px`):** Displays the delivered stimulus (including structured observation tables when present) and question prompt persistently so learners can cross-reference stimulus quantities and units both while answering and while reading post-seal feedback.
- **Right Action & Verdict Bench (42% desktop, `border-left` hairline):**
  - **Single-choice:** Accessible `fieldset`/`legend` radio option rows with keyboard navigation, selection highlight, and clear selection control; frozen ordered opaque option IDs verified strictly server-side.
  - **Numeric:** Explicit `Declared unit` specification row, finite numeric entry input with inline format validation, and a live `"Will record as: <value> <unit>"` commitment echo above `Submit answer`.
  - **Post-submission & authoritative result:** Transitions cleanly into the sealed submission receipt (`scoring_pending` awaiting authoritative score) and then into the authoritative result & strictly permitted feedback pane (`"Feedback on your answer"`) with inline expandable source citations (`[1]`) and clear transition into later teaching.
  - **Test-only opportunity mode:** Visually and structurally distinct (`--input` border treatment), stripping teaching hints, scaffolds, and later-teaching transitions cleanly.

### Learn Standard `#20` isolation & lifecycle recovery
- **Strict `#20` privacy across all phases and fallbacks:** Keys, scoring criteria, rubrics, weights, numeric tolerance rules, percentages, tier codes, and mastery calculations remain strictly server-side and NEVER appear in rendered UI, SSR payloads, client state, or accessible fallbacks (`shared/learn-v2-assessment-disclosure.ts`).
- **Complete resume & recovery states:** Covers resumed mid-entry drafts, inline invalid numeric input recovery, saved answers awaiting authoritative score, already-submitted receipts, retryable scoring/network errors with explicit recovery CTA, and unavailable/expired opportunities.
- **Separate Phase D formative contract:** Preserves Phase D formative retrieval and feedback independently; Today native delivered-envelope integration (`TodaySession.vue`) and Phase F capability flags (`false` by default) govern admission.

### Visual tokens, accessibility & responsive parity
- **Warm Focus semantic tokens only:** Uses `--background`, `--card`, `--border`, `--input`, `--foreground`, `--muted-foreground`, `--primary`, `--primary-foreground`, and semantic status tokens with zero raw hex values, zero `100vh`/`100dvh` viewport traps, WCAG 2.1 AA contrast across Dark + Light themes, and clean stacking on `390px` / `320px` viewports.

## Building it

Before writing any UI code for `#649` / Phase F graded activities in Today (`M4-06`), the implementer must read this file (`decision.md`), [`approved.html`](./approved.html), and the M4 Pre-Build Spec Audit invariants (`ADR-0010`, `ADR-0015`, `ADR-0016`, `#480`). Verify Dark and Light themes across desktop (`1200px`), `390px`, and `320px` viewports across both formats (`single_choice`, `numeric`), both modes (`standard`, `test_only`), and all lifecycle/recovery states, then run the Design Climb [fidelity mode](../climb.md#modes) against `approved.html`.
