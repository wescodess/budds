# Failed Learn deep-link recovery: design decision

Issues: [#391](https://github.com/wescodess/budds/issues/391), [#403](https://github.com/wescodess/budds/issues/403), part of [#394](https://github.com/wescodess/budds/issues/394). Approved mockup: [`approved.html`](./approved.html).

**Chosen:** Concept 1 — Handoff row (round 1, [`approved.html`](./approved.html)). Renders a calm, single-row `rounded-lg border border-border bg-card` recovery surface aligned under a sentence-case `Learn` caption (`font-inter text-xs font-medium text-muted-foreground`), with one primary action at the row's end on desktop and stacked full-width `min-h-11` buttons on mobile (`<768px`).

**Rejected (round 1):** [Quiet Void](./rejected-1-quiet-void.html), [Anchored note](./rejected-1-anchored-note.html), [Split horizon](./rejected-1-split-horizon.html), [Top threshold](./rejected-1-top-threshold.html).

**Approval:** Round 1, Concept 1 — Handoff row, explicitly approved by the owner after reviewing dark desktop, light desktop, and dark `390px` phone previews. Exact owner words: `"1"` followed by `"Satisfied"`.

**Date:** 2026-12-08

## Contract summary

### Shared states and approved copy
One shared Vue component (`app/components/learn/LearnDeepLinkRecovery.vue`) renders both recovery modes across every Learn deep-link route:

- **Terminal unavailable (`mode: 'unavailable'`):**
  - Covers missing, deleted, foreign, malformed, and wrong-table IDs identically with zero foreign-record or table-type disclosure and no retry button.
  - Semantics: `role="status"`, `data-tone="neutral"`, `aria-labelledby` bound to the heading.
  - Icon: `Compass` (`text-muted-foreground`).
  - Heading: `This study link isn’t available`
  - Body: `This link can’t be opened from your account. Head back to Learn to open your study spaces.`
  - Primary CTA: `Back to Learn` with `ChevronRight` linking to `/app/learn`.
  - Caption: `Your study spaces in Learn aren’t affected.`
- **Transient connection / read error (`mode: 'error'`):**
  - Covers temporary network, transport, or server read failures where retrying is meaningful.
  - Semantics: `role="alert"`, `aria-labelledby` bound to the heading.
  - Icon: `CircleAlert` (`text-[var(--learn-error)]`).
  - Heading: `Couldn’t load this study link`
  - Body: `Something interrupted the connection while opening this page. Try again, or return to Learn.`
  - Primary CTA: `Try again` with `RotateCw` (switches to `Loader2` + `Checking link…` while retrying).
  - Secondary outlined CTA: `Back to Learn` linking to `/app/learn`.
  - Caption: `Your saved progress stays intact while the connection recovers.`

### Covered routes and boundaries
- Canonical adaptive Void route: `app/pages/app/learn/void/[threadId].vue`
- Legacy adaptive redirect entry: `app/pages/app/learn/thread/[threadId].vue` and `server/middleware/0.learn-thread-redirect.ts` (redirects once to `/app/learn/void/:threadId` and settles into the same recovery state)
- Learn V2 workspace route: `app/pages/app/learn/[learningVoidId]/index.vue`
- Learn V2 calibration route: `app/pages/app/learn/[learningVoidId]/calibration.vue`
- Learn V2 session route: `app/pages/app/learn/[learningVoidId]/sessions/[sessionId].vue`
- Signed-out arrival continues to follow the `#377` / `#653` signed-out redirect contract untouched.
- V2 routes never probe `courses` or `learningThreads` (zero cross-table probes, zero inferred cross-table redirects, zero historical event rewrites, zero new entitlements).
- Open-check pause denials (`test_open`, `disclosure_unknown` when `LEARN_MEASUREMENT_CAPABILITIES.responses` is enabled) continue to render `LearnOpenCheckNotice` without a retry button.

### Design system rules
- Semantic tokens only (`bg-card`, `bg-background`, `bg-primary`, `text-foreground`, `text-muted-foreground`, `text-primary-foreground`, `border-border`, `border-input`, `text-[var(--learn-error)]`, `var(--learn-focus-ring)`).
- No `<style>` blocks, no raw hex or `amber-*`/`orange-*` classes, no gradients, no drop shadows, no `uppercase tracking-*` eyebrows, and `prefers-reduced-motion` safe.
