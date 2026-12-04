# Session recovery: design decision

Decisions: [#376](https://github.com/wescodess/budds/issues/376) (prerequisite block) and [#381](https://github.com/wescodess/budds/issues/381) (deferred map or plan change). Implementation: [#465](https://github.com/wescodess/budds/issues/465) (D16) and [#466](https://github.com/wescodess/budds/issues/466) (D17). Approved mockup: [`approved.html`](./approved.html).

**Chosen:** Count with "See all" (round 2), built on the round 1 concept One step back. Where the learner tried to start, one card names the next topic to review, why in one plain sentence, and two ways through: "Study it first" or "I know it, check me". With several gaps the caption reads "Next topic to review · 1 of 3", and one line says "Start with this one. You can do the other 2 in any order." with "See all". See all opens a dialog on desktop and a bottom sheet on phones that lists every gap in the server's order with its own Check me and Study it, the lead marked "Up next". A pass moves the card to the next gap. When a new map or plan has to wait, one card above the draft names the thing to act on, with the same count and See all for anything else holding it, and Accept is outlined and disabled beside the reason until nothing is in the way.

**Rejected:**

- Round 1: [What comes first](./rejected-1-what-comes-first.html), [Warm-up first](./rejected-1-warm-up-first.html), [Ask at the door](./rejected-1-ask-at-the-door.html), [Today points to the path](./rejected-1-today-points-to-the-path.html).
- Round 2: [Refined](./rejected-2-refined.html), [Fold opens into the list](./rejected-2-fold-list.html).

**Owner's words on approval:** `i approve your reccomendations on the round-2 and that should be the final round.`

**Also in the owner's words:**

- Round 1: `recommended all` (One step back, with the outlined Accept while a map change waits accepted in principle).

**Date:** 2026-12-03

## Accepted trade-offs

- On a phone, when the list is expanded, Resume drops below the first screen (judge findings A1 and C2). Fixing it would change the layout, so it stays.
- The card caption reads "Next topic to review" instead of "First, one step back". Only the caption changed; the concept is still one step at a time.

## Approved additions

Everything else comes from what already exists in the app.

- Light `--muted-foreground` is `oklch(0.510 0.013 58.1)`, from [#633](https://github.com/wescodess/budds/issues/633) via [#658](https://github.com/wescodess/budds/pull/658). `approved.html` is built with it.
- Learner instructions and state labels use `text-foreground`. `text-muted-foreground` stays for metadata only: the Today eyebrow, the Void name and source lines.
- Every still-blocking topic uses `text-[var(--learn-attention)]` on its icon, whatever the reason. The text beside it names the state.
- In the learning map's bar, while the map is waiting, Accept learning map is the outlined button, `disabled`, with `aria-describedby` pointing at a lock line that gives the reason ("Can't accept yet: waiting on a result"). It is filled again once nothing is waiting.
- The See all list uses the existing `alert-dialog` and `drawer` treatments (`bg-black/80` overlay, `rounded-2xl`, `shadow-lg`), anchored to the viewport, with the header and Done fixed and the list scrolling inside.
- The success icon `text-green-700 dark:text-green-400`, already approved in [quiz-grading-results](../quiz-grading-results/decision.md).
- The answer field grows with its content (`field-sizing-content`), and the confidence scale is labelled "How sure are you of this answer?" with "1 · Not sure" and "5 · Very sure" under its ends.

The chevron over the end of the workspace tab strip at phone widths is a mockup affordance on existing shell chrome, which belongs to [#553](https://github.com/wescodess/budds/issues/553). It is not part of this build.

## Product decisions carried into the build

- Learners only answer questions. No criteria, rubric, weights, scores or mastery states appear; `state` maps to plain words only ("Slipped in your last check", "Not shown on your own yet").
- No scoring language. A pending result reads "Your answer from Tuesday is saved. Its result isn't in yet." A retryable failure reads "The result is taking longer than usual." with "Try again", which asks again for the same saved answer.
- "I know it, check me" runs a check, never a bypass: one unassisted question, help hidden, confidence required, as in the approved delayed check.
- A removed source offers only "Review sources". No check is offered on it.
- A failed read offers only "Try again" and is never shown as a failed lesson. A stale plan offers "Reload".
- A deferred map or plan change is never queued. The draft stays a draft, Accept asks the server again, and nothing is cancelled to make room.
- A result that can't be confirmed has no learner action and no guess. The card says "Look again tomorrow. Nothing is lost while you wait." Use a server time instead of "tomorrow" if one exists.
- Today and the Canvas show the same result with the same card.

## Open server-contract questions

Return these to the orchestrator before building the parts that depend on them; do not invent the semantics.

1. **Skip-ahead check command (#465).** [#368](https://github.com/wescodess/budds/issues/368) allows skipping ahead only through a command that establishes source-bound, unassisted evidence through the existing scoring and transition authority, then retries admission. No such command exists yet.
2. **"Study it first" target (#465).** The blocked result carries only `objectiveId`, `state` and `reason`, and must not create a replacement lesson. The UI needs a server-supplied link to an existing session for that topic.
3. **Deferred-result fields (#466).** `revision_replacement_deferred` `reasonCodes` and `blockingReferences` must carry learner-safe details: session title, start date, and kind (open session, result pending, result taking longer, can't be confirmed, booked check).
4. **Booked-check date (#466).** The date shown for a booked check must come from the server. Omit it if the server can't provide it.

## Building it

Read this file and `approved.html` before writing UI code. After the build, compare it with `approved.html` and `DESIGN.md` in a browser, including mobile, then run the [climb's fidelity mode](../climb.md#fidelity-and-revamp-rounds) with the capture of `docs/design/surfaces/learn-session-recovery.json` as `TARGET`.
