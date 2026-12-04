# Example-to-new-case flow: design decision

Decision ticket: [#379](https://github.com/wescodess/budds/issues/379). Implementation: [D13 #462](https://github.com/wescodess/budds/issues/462) (rich-content player) and [D14 #463](https://github.com/wescodess/budds/issues/463) (Today and Canvas). Approved mockup: [`approved.html`](./approved.html). Capture definition: [`learn-session-flow.json`](../surfaces/learn-session-flow.json).

**Chosen:** Refined threshold (round 2, variation 1), the refinement of Threshold (round 1, concept 2). Study runs one part at a time, under a progress bar split into “Study” and “On your own”. Practice is committed, then compared with one source-backed way to finish it. A short screen of its own then stands between study and the new case. It lists the cases studied (names only), says what changes when the case starts, and offers “Start the new case” or “Look at the example again”, which is still studying.

The new case shows its question only once the server opens it, under a smaller title so the question leads. Help is one outlined button on the case card. It opens a drawer over the dimmed case, and nothing is recorded until the learner picks the worked example or a hint. Either choice adds a neutral “Had help” marker until submit. The answer, explanation and confidence are submitted together. After sealing, the explanation guide appears beside a pending status, and the example reopens freely.

**Rejected:**

- Round 1: [Clean break](./rejected-1-clean-break.html), [One thread](./rejected-1-one-thread.html), [Side by side](./rejected-1-side-by-side.html), [Sealed case](./rejected-1-sealed-case.html).
- Round 2: [Lighter threshold](./rejected-2-lighter-threshold.html), [Quiet room blend](./rejected-2-quiet-room-blend.html).

**Owner’s words on approval:** `i approve your reccomendations on the round-2 and that should be the final round.`

**Date:** 2026-12-03

## Round 1 decisions

The owner picked Threshold and decided:

- The “Had help” marker is neutral: a muted icon with foreground text, not the attention colour.
- The answer, explanation and confidence are one submission, and a written “I’m not sure” counts as an answer.
- Help during an ordinary new case is allowed and recorded.
- The example reopens freely once the case is sealed.

## Round 2 decisions

The owner accepted the recommendations on the three open questions:

1. **Help content opens in DESIGN.md’s dimmed drawer**, not an undimmed side sheet. The case and the learner’s draft stay where they were underneath. On phones the drawer comes up from the bottom.
2. **Submit stays enabled**, and missing parts are named under their fields on submit. This matches the approved delayed check, on Today and Canvas. Copy: “Write your explanation before you submit.” and “Choose how sure you are.”
3. **Input borders reach at least 3:1** against the card and the page, through the `--input` token values below. The token change ships separately.

## Tokens

`approved.html` compiles these values. Both token changes ship in their own PRs, not with this record.

| Token | Theme | Current | Approved file | Against card | Against page |
|---|---|---|---|---|---|
| `--muted-foreground` | Light | `oklch(0.553 0.013 58.1)` | `oklch(0.510 0.013 58.1)`, from [#633](https://github.com/wescodess/budds/issues/633) / [PR #658](https://github.com/wescodess/budds/pull/658) | 4.98:1 | 5.29:1 |
| `--input` (proposed) | Light | `oklch(0.87 0.006 73.6)` | `oklch(0.62 0.008 73.6)` (`#898581`) | 3.15:1 | 3.34:1 |
| `--input` (proposed) | Dark | `oklch(1 0 0 / 15%)` | `oklch(1 0 0 / 38%)` | 3.57:1 | 3.55:1 |

Ratios are computed for the `--card` and `--background` values in `app/assets/css/tailwind.css`, with the dark border composited over each surface. The proposed `--input` sits in the same hue family as the light surfaces. The token PR should check other uses of `--input` in both themes, such as the outline button’s dark `bg-input/30` fill.

The token shipped in [#659](https://github.com/wescodess/budds/issues/659) with light `oklch(0.61 0.008 73.6)` (`#86827e`), one lightness step darker than proposed. The proposed `0.62` measured 2.96:1 against light `--muted` and `--secondary`; `0.61` gives 3.28:1 on the card, 3.48:1 on the page and 3.09:1 on `--muted`. Dark ships as proposed.

## Product decisions carried into the build

- The new case’s question is not in the page until the server opens the case. “Opening a new case…” shows while it opens.
- Looking back before starting is ordinary study and records nothing. Opening the Help drawer records nothing; choosing the example or a hint does.
- The drawer shows the worked example in the same rich-content player, with its citations and sources. A hint is offered as the smaller option inside it.
- Practice and explanation guides are source-backed teaching, labelled “from your sources”. Learners see no criteria, rubrics, weights, marks or scores. Practice is “Read it next to yours”, and the explanation guide is “A general guide from your sources, not feedback on your answer.”
- When no unseen case can be opened, the threshold says so, gives the case back to Today, and keeps looking back available.
- A Canvas activity that is only an application opens on the threshold without the study list. It never shows made-up study steps.
- Saving, conflict, offline and scoring-recovery states follow the approved [delayed check](../learn-delayed-check/decision.md).
- The scored result reuses the approved delayed-check result pattern.

## Approved additions

Everything else comes from what already exists in the app.

- The help drawer: the Knowledge Drawer pattern (`--card`, edge `shadow-lg`, dimmed Void), from the side on wide screens and from the bottom on phones.
- The progress bar split into “Study” and “On your own”, with the current part’s label in `text-foreground`.
- The neutral “Had help” pill: border chip with a `text-muted-foreground` icon.
- The `--learn-attention` icon on “There isn’t a new case ready yet”. The pending spinner uses the existing `--learn-attention` treatment, and error icons use `text-destructive` with foreground text.

Existing drift the design does not copy: uppercase tracked eyebrows, `amber-100` notices, 10px stage labels, and the icon-only Leave on phones.

## Checks at approval

- `pnpm design:capture learn-session-flow` equivalent on `approved.html`: 6 captures (dark and light at 1280, 390 and 320), 0 violations.
- Concept check per round: each option had one blind Sol 6.2 critique. Findings that did not change a concept were fixed before presentation. Objections that would change a concept went to the owner, who settled the remaining ones with the round 2 decisions above.
