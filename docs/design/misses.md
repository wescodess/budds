# Design misses

Every miss makes the next run better. A miss is a correction from the human dev at a [Design Climb](climb.md) presentation, or a UI fix to a surface after its approval.

The orchestrator logs each miss in the same PR as its fix, or in the climb's PR when there is no fix yet. Promote it in that PR too, unless the table below sends it to the human dev.

## Promotion

Use the first row that would have caught the miss.

| Miss | Becomes | Who decides |
|---|---|---|
| Greppable in source | Rule in `pnpm design:ratchet`, with its baseline | Automatic only when `DESIGN.md` or the [anti-slop checklist](../agents/design-skills.md#anti-slop-checklist) already states the rule. Otherwise the human dev. |
| Measurable when rendered | Automated check in `pnpm design:capture` | Same condition. |
| A state nobody captured | New entry in `docs/design/surfaces/<surface>.json` | Automatic. |
| Taste | Taste case: an entry below with `Type: taste` | Logging is automatic. Any new rule, token or rubric line goes to the human dev. |

A promotion is done when the new rule, check or surface entry fails or shows the original miss, and the log entry links to it. A taste case is done when its entry links what the human dev chose and rejected, using `docs/design/<slug>/` files or commits. Reference-product screenshots never enter a taste case.

## Entry format

```markdown
### YYYY-MM-DD <surface>: <short title>

- Source: <climb ledger link, or UI fix PR>
- Words: "<the human dev's exact words, or the fix PR's description>"
- Type: greppable | measurable | not captured | taste
- Judges: flagged | missed | not run
- Promotion: <link to the rule, check or surface entry> | taste case | awaiting human dev
- Chosen and rejected: <taste cases only: links>
```

## Log

### 2026-12-03 app-wide: input borders below 3:1 non-text contrast

- Source: [#659](https://github.com/wescodess/budds/issues/659), owner decision in [learn-session-flow](learn-session-flow/decision.md#round-2-decisions)
- Words: "Raise the shared `--input` border token so that text-field and input borders reach at least 3:1 against both card and page backgrounds, in light and dark themes."
- Type: measurable
- Judges: not run
- Promotion: the [input border contrast test](../../tests/component/global/input-border-contrast.test.ts) fails on the old tokens: light `oklch(0.87 0.006 73.6)` measured 1.28:1 on `--card` and 1.36:1 on `--background`, dark `oklch(1 0 0 / 15%)` 1.58:1 and 1.51:1, and the folder-tinted `--input` fell to 1.06:1 (Cerulean on dark `--muted`). It now checks the global page, card, popover, muted, secondary and sidebar surfaces and all 20 folder-tinted ones in both themes. Worst cases after: light 3.09:1 on `--muted`, dark 3.55:1 on the page, folder light 3.11:1 (Mantis on `--muted`), folder dark 3.10:1 (Persimmon on `--muted`). Folder dark `--input` is now translucent, white tinted toward the folder colour at 41% alpha, so dark field fills composite like the global token. Dark fills drop from `bg-input/30` and `/50` to `/8` and `/12`. An opaque folder `--input` with `/12` and `/20` fills had pulled placeholder text to 3.91:1 (Saffron, hover). The test pins those opacities in `app/` and checks placeholder `--muted-foreground` at 4.5:1 or above on filled fields on the global page and card and on all 20 folder colours. Placeholder text on folder-tinted dark `--muted` is already 4.27:1 with no fill (Saffron), which is older debt the test leaves out. Folder-tinted `--accent` hover fills are not a resting surface and stay below 3:1. `IconSelect` triggers and light outline buttons now use `border-input` too

### 2026-12-03 folder Learn and Learn home: Void wording for courses

- Source: [#399](https://github.com/wescodess/budds/issues/399), owner decision [#644](https://github.com/wescodess/budds/issues/644) item 12A
- Words: "“Your existing Voids remain available,” with “Learn” and “Create Void,” plus aligned folder labels."
- Type: not captured
- Judges: not run
- Promotion: mounted assertions on each label, listed in the [Phase B inventory](../verification/phase-b-void-contracts.md#folder-scoped-v1-labels-deferred-to-399)

### 2026-12-03 learn-delayed-check: terminal Canvas card promised a Today row

- Source: [#609](https://github.com/wescodess/budds/issues/609), owner decision [#644](https://github.com/wescodess/budds/issues/644) item 15A
- Words: "Use neutral copy without a future-row or replacement promise."
- Type: not captured
- Judges: flagged
- Promotion: the [Canvas check copy regression](../../tests/component/learn-adaptive/canvas-check.test.ts) pins the body when the check was never opened and when an opened check is cancelled or abandoned, and rejects cause, Today or replacement wording. The exact wording awaits owner confirmation; see the [decision record](learn-delayed-check/decision.md#owner-decision-2026-12-03)

### 2026-12-03 Today: small summaries, mismatched Leave name, offline banner contrast

- Source: [#597](https://github.com/wescodess/budds/issues/597), owner decision [#644](https://github.com/wescodess/budds/issues/644) item 14A
- Words: "Prioritize target size, accessible Leave name and offline contrast."
- Type: measurable
- Judges: flagged
- Promotion: `pnpm design:capture learn-delayed-check-build` already measures all three. Comparing the base capture `89c4fee` with the branch capture `192f75e`, `target-size-24` falls from 60 findings to 0, axe `label-content-name-mismatch` from 10 to 0, and axe `color-contrast` on the offline banner in the light `save-failed` state from 3 to 0 (`#bb4d00` on `#f7ecdb`, 4.3:1). The [offline banner regression](../../tests/component/learn/offline-banner.test.ts) resolves the banner's text and icon colours from the tokens and asserts their ratios in both themes. The [Today session regression](../../tests/component/learn-v2/today-session.test.ts) pins the Leave name and the targets

### 2026-12-03 app-wide: light muted text below AA on cards and the page

- Source: [#633](https://github.com/wescodess/budds/issues/633), owner decision [#644](https://github.com/wescodess/budds/issues/644) item 13A
- Words: "Darken the shared token to at least 4.5:1 on cards and the page."
- Type: measurable
- Judges: flagged
- Promotion: the [token contrast test](../../tests/component/global/muted-foreground-contrast.test.ts) fails on the old `oklch(0.553 0.013 58.1)` (4.15:1 on `--card`, 4.41:1 on `--background`). It also checks the worst folder-tinted pairing in both themes, including the rail count badge on tinted `--muted`, which now uses `--foreground` (Sangria in light: 4.04:1 before, 11.45:1 after). The darker token also dropped unlabelled fenced code inside a quoted assistant message, on the fixed `#0f0d0c` code fill, from 4.03:1 to 3.36:1. Fenced code now uses stone-100 (17.78:1), which also fixes the same code outside quotes in light mode (`--foreground` at 1.01:1); the [chat message regression](../../tests/component/chat/chat-message.test.ts) resolves the classes and asserts the ratio. Axe `color-contrast` in `pnpm design:capture` already measures the rendered pair

### 2026-11-22 learner-map-editor: time range and Split below the map's 15-minute minimum

- Source: [#514](https://github.com/wescodess/budds/pull/514)
- Words: "Split into 15 + 15 minutes, showing the increase before Save (Recommended)"
- Type: not captured
- Judges: not run
- Promotion: [split surface entry](surfaces/learner-map-editor-build.json), [split and time-range regressions](../../tests/component/learn-v2/learning-trail.test.ts), [registered save regressions](../../convex/learnV2MapCalibration.test.ts)

### 2026-11-22 Audio Overview: stale interjection failure restored released media

- Source: [#514](https://github.com/wescodess/budds/pull/514)
- Words: "Pending interjection failures cannot restore revoked or replacement media."
- Type: not captured
- Judges: not run
- Promotion: [interjection recovery regressions](../../tests/component/audio-overview/interjection-recovery.test.ts)

### 2026-11-22 teaching reads: revocation and late completion recovery

- Source: [#514](https://github.com/wescodess/budds/pull/514)
- Words: "Explicit denials clear retained/offline teaching independently of retry availability; stale review completions cannot claim a replacement session key."
- Type: not captured
- Judges: not run
- Promotion: [offline revocation regressions](../../tests/component/learn/section-page-offline-denial.test.ts), [completion recovery regressions](../../tests/component/learn-v2/review-read-failure.test.ts)

### 2026-11-06 learn-delayed-check: the owner kept Today lighter than the recommendation

- Source: [#361 ledger](https://github.com/wescodess/budds/issues/361)
- Words: "i like 4,1" (round 1, recommendation was Quiet room alone); "todays points satisfied" (round 2, recommendation was Shared receipt)
- Type: taste
- Judges: not run (concept checks never rank options)
- Promotion: taste case
- Chosen and rejected: chose [approved.html](learn-delayed-check/approved.html), where Today carries one status row and never shows feedback; rejected the recommended [Shared receipt](learn-delayed-check/rejected-2-shared-receipt.html), which repeats the result on Today, and [One page](learn-delayed-check/rejected-2-one-page.html), the heaviest Today

### 2026-11-06 Delayed check: neutral icons replacing state colors

- Source: [#409 pilot](https://github.com/wescodess/budds/issues/409), [#528 owner decision](https://github.com/wescodess/budds/issues/528)
- Words: "neutral gray replacing meaningful colour"
- Type: measurable
- Judges: flagged
- Promotion: [Functional Colors](../../DESIGN.md#functional-colors), [`status-tone` capture check](../../scripts/design-capture-checks.mjs), [browser regression](../../scripts/design-capture.browser.test.mjs). Straight back at `65943ab` reproduces the state 7 spinner and state 12 Not yet icon; `47796b9` supplies the corrected version. Across both themes and three widths, those two states fall from 12 findings to zero (24 total findings before, 12 after; restored-answer and unavailable-check statuses remain). Rendered color and inherited styling require measurement rather than a source ratchet.

## Shrink

Rules and rubric lines only pile up unless something removes them. Run a shrink after any PR that adds a rubric line, ratchet rule or check, and before moving the climb into a global skill:

1. Between runs, delete one piece of rubric or skill text at a time. These stay whatever the checks show: human-only approval, the five-concept rule, the approval record, `DESIGN.md` precedence, reference storage and `review-gate`.
2. Run `pnpm design:ratchet`, then `pnpm design:capture <surface> --compare <dir>` on the surfaces that text covers, with `<dir>` as the capture from before the deletion. Both must pass.
3. For each taste case judges flagged, give the chosen and rejected options to one fresh judge using the shrunk rubric. The case stays green if the judge still raises the human dev's complaint against the rejected option.
4. Keep the deletion only if steps 2 and 3 stay green. Restore it otherwise.
5. Ship the shrink as its own PR. Update `skills-lock.json` if a skill changed. Changed rubric text means new noise measurements in later runs.

Step 3 is a regression check on known cases. It does not show that judges share the human dev's taste.

## Calibration: deferred

Calibrating judges against taste cases waits until enough independent decisions exist. When it runs, split by decision and by surface, never by option pair, keep an untouched final set, and report uncertainty with the result.

Collection starts now: `ui-design-gate` saves rejected options beside `approved.html`.
