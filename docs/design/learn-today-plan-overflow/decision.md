# Today plan overflow: design decision

Issue: [#640](https://github.com/wescodess/budds/issues/640). Direction: Option A, chosen by the owner on 2026-12-03 in [#644](https://github.com/wescodess/budds/issues/644): an inline plan action beside the overflow notice, with neutral copy for incomplete results. Approved mockup: [`approved.html`](./approved.html).

**Chosen:** Companion row (round 1, concept 1). The notice is a second row under the check, built from the same row shell as the approved check row, with "Open learning plans" at its end. The check keeps the one filled button and the plan action is outlined. When nothing on Today can start, the row stands alone under the Today heading and its action is filled. An incomplete plan count gets the same row with no title, the line "Your other sessions are in your learning plans." and a text link. The notice is neutral (`data-tone="neutral"`), not a live region, and hides once the session starts.

**Rejected (round 1):** [Header line](./rejected-1-header-line.html), [Session card footer](./rejected-1-session-card.html), [Lead strip](./rejected-1-lead-strip.html), [List footer](./rejected-1-list-footer.html).

**Approval:** Round 1, Companion row, visually approved by the orchestrator under the owner's standing delegation (2026-12-01, "take all reccomended answers as the defualt answers"). The orchestrator's words: `Owner-delegated UI Visual Approval (Round 1): APPROVED — Concept 1 ("Companion row")`. The ui-design-gate treats delegated approval as provisional: the owner confirms this design before the Today capabilities are activated ([#642](https://github.com/wescodess/budds/issues/642)) and before it reaches `main`.

**Date:** 2026-12-04

## Decisions confirmed with the approval

1. On `reason: 'today_plan_capacity'` with nothing to start, the plan row replaces the "Your learning plan is safe" recovery copy, which described a provider failure that did not happen. The same applies to `planIncomplete: true` with `status: 'blocked'`.
2. The action reads "Open learning plans". The shared route label "Open V2 learning plans" is not shown to learners.
3. With `planIncomplete: true`, the text link still goes to `/app/learn?legacy=v2`. The server omits `planRoute` there, so the client uses that fixed route. With no check the row reads "Today can't list a session right now" and "Your plan hasn't changed. You can pick a session from your learning plans."
4. When a paused check leaves Today with a session but no admitted check (`status: 'ready'`), the row sits under the session header, reads "Start here, or pick another session from your learning plans." and the session keeps its filled Start.

## Build rules

- With the responses capability off, Today renders byte-identically to `dev`.
- `planRoute` is used only when it resolves to a same-origin `/app/learn` path. Anything else falls back to `/app/learn?legacy=v2`.
- Copy never names counts, candidates or capacity. Incomplete results never claim an overflow.
- No new tokens. One new icon use, `MapIcon` from `@lucide/vue`, in `text-muted-foreground`.
- The row replaces the recovery copy only for a verified overflow or `today_candidate_limit`. A retryable generation block, an evidence block, or a pending or empty Today with `planIncomplete: true` keeps its own view, and the row follows it with the text link, outside any live region.
- When Today is blocked but lists a ready Canvas check, the check row comes first with the only filled button, and the plan row uses the check copy beneath it.
