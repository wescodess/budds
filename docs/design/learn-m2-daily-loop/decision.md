# M2-B Personal University daily loop: design decision

Track: M2-B (Personal University Daily Loop — multi-subject timetable, weekly review, misconception register, verified academic transcript / `.ics` export & batch FreeBusy planner `#884`, `#885`). Approved mockup: [`approved.html`](./approved.html) (byte-identical copy of `04-split-horizon-ledger.html` from branch `design/m2-b-daily-loop-concepts`, commit `b5479935`).

**Chosen:** Concept 4 — Split-Horizon Desk (Round 1, [`approved.html`](./approved.html)). Extends the owner-approved Split Notebook grammar from [`learn-how-youre-learning`](../learn-how-youre-learning/decision.md) into a calm two-horizon daily focus + weekly ledger desk: a quiet left index column holding the weekly budget summary, 1-tap `Today's energy` selector (`Full 45m`, `Std 25m`, `15m Min`), **Today** briefing entry, **Subject portfolio** lifecycle overview, and **Reflection & How you're learning** entry, paired with a focused right desk that renders one clean pane at a time (Today Briefing, Portfolio & Feasibility Tradeoffs, or Weekly Review & Misconception Register) with quiet editorial rhythm and zero card-soup.

**Rejected (Round 1):**
- [Concept 1 — Morning Briefing](./rejected-1-morning-briefing.html) (`01-morning-briefing.html`): Calm editorial broadsheet stacks daily focus, weekly schedule, portfolio controls, and review into a longer vertical flow that adds scroll distance when comparing today's prescription against portfolio tradeoffs.
- [Concept 2 — Weekly Agenda Spine](./rejected-1-weekly-agenda-spine.html) (`02-weekly-agenda-spine.html`): Time-first two-zone workspace foregrounds timetable grid mechanics over the calm Split Notebook hierarchy and subject-level lifecycle context.
- [Concept 3 — Focus-First Today](./rejected-1-focus-first-today.html) (`03-focus-first-today.html`): Void hero with progressive disclosure strips keeps the opening view minimal, but tucks the weekly ribbon, portfolio tradeoffs, and misconception register behind multiple collapsed strips.
- [Concept 5 — Academic Registrar](./rejected-1-academic-registrar.html) (`05-academic-registrar.html`): Dignified term sheet & hairline ledger feels closer to an institutional registrar ledger than a quiet personal study workspace aligned with the rest of Budds Learn.

**Approval:**
- **Approval type:** Explicit human owner visual approval (Round 1, no follow-up rounds required).
- **Exact owner words (`2026-12-14`):** `"For the uis, margin and split deck"` followed by `"Approve both as-is"`.

**Date:** 2026-12-14

**Model routing note:** Generated on `antigravity / gemini-4-neon` (`thought_level: "xhigh"`) under the active temporary Opus-OFF override with the 5-Point Neon Opus-Bar Protocol; explicit human visual approval was issued directly by the owner.

## Implementation contract notes

### Two-horizon daily loop & calm study rhythm
- **Left Index Column:** Displays the active weekly budget (`0 overlaps`), 1-tap `Today's energy` selector (`Full 45m`, `Std 25m`, `15m Min`) that immediately adapts today's prescription without penalty, **Today** briefing, **Subject portfolio** (`Active`, `Maintenance`, `Paused`, `Archived`), and **Reflection & How you're learning**. Collapses cleanly into a mobile `Browse index` disclosure bar on narrow widths (`390px` / `320px`).
- **Pane 1 — Today Briefing Desk:** Single filled amber primary action (`Start 25m session`), gentle zero-penalty missed-session reflow strip (`Reflow to Thu 19:15` / `Keep for later`), conflict-free 7-day weekly schedule ribbon, honest `0 active subjects` empty state preserving prior mastery rungs and misconception tags, and non-destructive offline timetable sync recovery banner (`Retry sync`).
- **Pane 2 — Portfolio & Feasibility Tradeoff Desk:** Surfaces explicit multi-subject budget overruns with conflict-free tradeoff options (trimming a track, pausing maintenance, or raising the weekly cap) alongside per-subject lifecycle and priority controls while leaving completed history and mastery ladders untouched.
- **Pane 3 — Weekly Review & Misconception Register Desk (`How you're learning` Layer 2):** Displays deterministic weekly review facts (actual vs. planned minutes, capabilities earned, recurring time-slot blockers), an opt-in gentle load-easing prompt (`Accept lighter week` / `Keep pace`), and the Layer 2 Misconception Register (`Active`, `Improving`, `Resolved`) with inline consequence confirmation (`Practise unseen case`).

### Connected Personal University affordances
- **Verified academic transcript & RFC 5545 `.ics` calendar export / batch week FreeBusy planner (`#885`):** Integrates cleanly within the Split-Horizon Desk grammar (schedule export & conflict-free calendar sync from the Today/Portfolio horizon; portable verified academic transcript export alongside Weekly Review & demonstrated capabilities) using the same hairline surfaces and non-intrusive outline actions without adding unapproved chrome or tabs.
- **Expanding Maps Level N+1 & maintenance pathways:** Supports subjects in `Active` and `Maintenance` lifecycles with clean transitions into Level N+1 expansion or lightweight retention sessions without punishing missed slots or erasing prior demonstrated rungs.

### Guardrails, visual tokens & responsive parity
- **Learn Standard `#20` & Layer 2 boundaries:** Misconception Register and Weekly Review entries are strictly optional scaffolding (`Layer 2`) with zero answer keys, rubrics, grading weights, numeric mastery percentages, or streak guilt.
- **Warm Focus semantic tokens only:** Uses `--background`, `--card`, `--border`, `--foreground`, `--muted-foreground`, `--primary`, `--primary-foreground`, and semantic status tokens with verified dark and light parity and WCAG 2.1 AA contrast.
- **Responsive & accessible states:** Verifies `Normal day`, `15m + Reflow`, `Tradeoff`, `Review + Misconceptions`, and `Stress` (long unbreakable subject/misconception text, 0 active subjects, and offline sync recovery) across desktop (`1200px`), `390px`, and `320px` viewports with keyboard focus retention and `min-h-11` interactive targets.

## Building it

Before writing any UI code for the M2-B Personal University daily loop, the implementer must read this file (`decision.md`) and [`approved.html`](./approved.html) first. After building, verify dark and light themes across desktop (`1200px`), `390px`, and `320px` viewports across all five states (`Normal day`, `15m + Reflow`, `Tradeoff`, `Review + Misconceptions`, and `Stress`), then run the Design Climb [fidelity mode](../climb.md#modes) against `approved.html`.
