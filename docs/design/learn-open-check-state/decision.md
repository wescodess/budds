# Open-check state for teaching surfaces: design decision

Issue: [#559](https://github.com/wescodess/budds/issues/559). Approved mockup: [`approved.html`](./approved.html).

**Chosen:** Handoff row (round 1, concept 1). Full-page teaching surfaces render the open-check notice as a horizontal `rounded-lg border border-border bg-background` row aligned beneath the surface header, extending the same row shell already approved on Today ([`learn-delayed-check`](../learn-delayed-check/decision.md) and [`learn-today-plan-overflow`](../learn-today-plan-overflow/decision.md)). The status icon carries `var(--learn-attention)` (`--warning`), the headline and optional learner-safe topic stay in `text-foreground`, and one filled amber primary button ("Go to your check") sits at the row’s end and wraps beneath the copy on narrow widths. When no resolvable check link exists, the action demotes honestly to an outlined "Open Today" button; when check status cannot be confirmed (`disclosure_unknown` / `unavailable`), the copy stays calm and non-retryable with a text link to Today. Inside embedded blocks and cards, the outer border drops so the state flattens into a borderless top-ruled band with an underlined link (zero nested cards). Inside the `240px` folder rail, a compact stacked block preserves full `min-h-11` touch-target height on the check link.

**Rejected (round 1):** [Centered pause card](./rejected-1-centered-pause-card.html), [Split status and destination](./rejected-1-split-status-destination.html), [Editorial rule](./rejected-1-editorial-rule.html), [Banner and quiet placeholder](./rejected-1-banner-placeholder.html).

**Approval:** Round 1, Handoff row, visually approved by the orchestrator under the owner’s standing UI visual delegation (2026-12-01, "take all reccomended answers as the defualt answers"). The orchestrator’s words: `Owner-delegated UI Visual Approval (Round 1): APPROVED — Concept 1 ("Handoff row")`. The ui-design-gate treats delegated approval as provisional: the owner confirms this design before the Learn measurement responses capability is enabled ([#642](https://github.com/wescodess/budds/issues/642)) and before it reaches `main`.

**Date:** 2026-12-06

## Build rules

### Capability-off parity
- With `LEARN_MEASUREMENT_CAPABILITIES.responses` off, all 21 teaching surfaces render byte-identically to `dev`.

### Density mapping across all 21 teaching surfaces
Implement one shared open-check state component family with three density variants (`page` | `embedded` | `compact`) replacing C4’s stopgap pause alert across all 21 `useTeachingQuery` / `teachingReadFailure` consumer files from [#514](https://github.com/wescodess/budds/pull/514):

- **Full-page (`density: 'page'` — 13 surfaces):**
  - `app/pages/app/folders/[id]/learn/index.vue`
  - `app/pages/app/folders/[id]/learn/[courseId]/index.vue`
  - `app/pages/app/folders/[id]/learn/[courseId]/[sectionId].vue`
  - `app/pages/app/learn/review.vue`
  - `app/pages/app/learn/void/[threadId].vue`
  - `app/components/audio-overview/AudioOverviewPlayer.vue`
  - `app/components/audio-overview/PublicAudioShell.vue`
  - `app/components/flashcards/RoomShell.vue`
  - `app/components/quiz/Taker.vue`
  - `app/components/quiz/Editor.vue`
  - `app/components/quiz/OverviewView.vue`
  - `app/components/quiz/ActiveView.vue`
  - `app/components/quiz/ResultsView.vue`
- **Embedded block / card (`density: 'embedded'` — 5 surfaces):**
  - `app/components/learn/QuizBlock.vue`
  - `app/components/learn/FlashcardBlock.vue`
  - `app/components/learn/AudioBlock.vue`
  - `app/components/quiz/CardPreview.vue`
  - `app/components/flashcards/RoomHistoryPanel.vue`
- **Compact sidebar / rail (`density: 'compact'` — 1 surface):**
  - `app/components/folder-shell/FolderShellRail.vue` (~240px width)
- **Today & shared journey adapter (2 surfaces):**
  - `app/components/learn-v2/TodaySession.vue` and `app/composables/useLearnV2Journey.ts` (Today keeps its approved check row from [`learn-delayed-check`](../learn-delayed-check/approved.html) for active checks and uses the shared `page` handoff row only where a paused fallback teaching read needs an open-check notice).

### Server open-check destination contract
- Extend the `test_open` denial payload (`convex/lib/learnV2HelpContract.ts` and `app/composables/useTeachingQuery.ts`) with an optional, strictly learner-safe destination object:
  - `checkDestination?: { href: string; topicLabel?: string | null } | null`
- **Validation & rendering rules:**
  - Only show the direct check link ("Go to your check") when `reason === 'test_open'` and `checkDestination.href` validates as a same-origin `/app/learn` route (for example `/app/learn/void/<threadId>`).
  - Never leak assessment question text, item IDs, answers, rubrics, scores, or counts. `topicLabel` is optional; omit the topic line cleanly when null or empty.
  - When `reason === 'test_open'` and `checkDestination` is missing or fails same-origin validation, render State 2: honest fallback copy and an outlined "Open Today" action pointing to `/app/learn` (never a broken check button).
  - Omit `checkDestination` entirely on `disclosure_unknown` and `unavailable` denials; render State 3 with calm unconfirmed-status copy and a quiet "Open Today" text link.

### State colour, contrast, and anti-slop rules
- Every pause (`test_open`), unconfirmed (`disclosure_unknown` / `unavailable`), and loading status icon or spinner uses `var(--learn-attention)` (`--warning`), never neutral muted gray alone on a `role="status"` block.
- All text beside the icon stays `text-foreground` (headline, topic) or `text-muted-foreground` (secondary guidance); never use warning-coloured text on light surfaces. Light `--muted-foreground` is `oklch(0.510 0.013 58.1)` and focus rings use `var(--learn-focus-ring)`.
- Amber `--primary` fill appears only on the single primary CTA per full-page view (`test_open` with a valid destination). Fallback ("Open Today"), embedded blocks, and compact rail links use outlined secondary or amber-underlined text links.
- Never render a retry button on pause denials (`test_open`, `disclosure_unknown`, `unavailable`).
- Embedded surfaces render a borderless top-ruled band inside the host block (zero nested cards).
- Compact rail links keep `min-h-11` (`44px`) interactive target height and wrap cleanly within `240px` without horizontal clipping.
- **Honest copy rule:** Copy must remain strictly accurate for the surface and must not imply that unsaved quiz edits or cleared offline downloads were preserved when a pause denial clears local drafts or cached course content. Prefer plain phrasing such as "Finish the open check, then come back here." where local edits or cached downloads may be discarded.
- No new CSS tokens, no gradients, no blur/glass, no card drop shadows, no `uppercase tracking-*` eyebrows, no exclamation points, and no pulsing animations (`prefers-reduced-motion` safe). Uses existing `@lucide/vue` icons (`CirclePause`, `CircleAlert`, `Loader2`, `ChevronRight`).

### Loading vs not-found contract (#559)
- With `LEARN_MEASUREMENT_CAPABILITIES.responses` enabled, `useTeachingQuery` initializes `data` as `null` rather than `undefined`, while tracking request state through `pending` and `status`.
- `app/components/quiz/Taker.vue`, `app/components/quiz/Editor.vue`, and `app/components/audio-overview/PublicAudioShell.vue` must key their loading state off `pending === true` (rendering the calm loading row + muted skeleton placeholders shown in State 6 of `approved.html`) and render the terminal "Quiz not found" / "This link is no longer active" view only when `!pending && !failure && data === null`.

## Open owner-review policy items carried from #559

Preserve the current fail-closed defaults during implementation unless the owner explicitly directs otherwise before enabling the responses capability:

1. **Offline cache (`forgetCachedCourse`):** A pause denial on a course or section page currently clears the entire course’s offline downloads because the denial does not scope to individual sections, requiring re-download after the check.
2. **Quiz editor drafts:** A pause denial currently discards unsaved quiz-editor drafts because drafts may contain answers.
3. **Audio read failures:** Audio playback currently stops and clears loaded media/transcripts on any failed read (including transient network errors), not only pause denials.

## Building it

Read this file and [`approved.html`](./approved.html) before writing UI code. After building, verify dark and light themes across desktop, `390px`, `320px`, and `240px` rail widths (including loading, not-found, `test_open` with/without destination, and `disclosure_unknown` states), and run the Design Climb [fidelity mode](../climb.md#fidelity-and-revamp-rounds) against `approved.html`.
