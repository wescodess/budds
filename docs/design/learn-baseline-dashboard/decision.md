# Internal baseline dashboard: design decision

**Approved:** 2026-12-01, by the owner, through the UI design gate for #367. It is implemented in C8.1 (#443).

## Chosen

**Concept 2, "Population matrix"** (`approved.html`).

The layout is a grid. Its columns are the populations: Today, Today with Canvas check, and Canvas. Its rows are verified learning gain and false mastery, each at day 7 and day 30.

Each tile shows its status chip first. Below that come the value, a "k of n paired" line, a compact interval chart, and one line per scorer stratum. A population that is not admitted appears as a single dashed column.

Opening a tile shows a right-hand drawer containing:
- the coverage funnel
- outcome counts
- starting bands
- forms
- quality

Before a sealed report exists, the grid keeps its shape and every tile states its reason.

## Owner's words (the selected answers, verbatim)

- Round 1 pick: "2 Population matrix (Recommended)"
- Satisfaction: "Satisfied with Concept 2"
- Additions: "Approve all additions"
- Tab colour: "Keep the app's neutral tabs (Recommended)"

## Approved additions to the design system for this surface

- An internal route under `app/pages/app/learn/internal/`.
- A "Baseline report" sidebar item, shown only with a viewer grant.
- A composed interval chart: an observed point, a band for the missing-outcome bounds, and a whisker for the 95% interval.
- Status chips built from the outline Badge, with a dot or icon and foreground text.
- A dashed "Synthetic" chip on cells that carry fixture-only evidence.

## Kept as is

Selected tabs and segments stay the app's neutral `ui/tabs` style. Blind judges flagged this; the owner kept the existing system.

## Rejected (round 1)

- `rejected-1-status-ledger.html`: one dense table grouped by population.
- `rejected-1-question-report.html`: a question-led document report.
- `rejected-1-horizon-comparison.html`: population tabs with day 7 and day 30 side by side.
- `rejected-1-readiness-checklist.html`: a pre-reading checklist with results beside it.

## Concept-check fixes already in the approved file

- Links use foreground text with an amber underline and chevron.
- The sidebar selection is a plain border and tint.
- The stale export note reads "Refresh this report before exporting."
- Access denied tells the reader to ask the project owner for access.

## Open contract questions for C8.1

Resolve these against the real report API before building:
- How a not-admitted Canvas population reaches the UI. Groups that fail publication are omitted.
- Whether `offline_contract_only` is a report reason code. Today it is an item-family code.
- What range input Refresh offers. `requestReport` needs an enrollment range and a cutoff.

## Notes

- Every number in the mockups is synthetic fixture data.
- The mockup control strip at the top is not part of the design.

## Amendments

### 2026-12-01: not-admitted column without counts

**Reason:** privacy. The report contract (#614, #616) withholds considered counts, because counts for overlapping runs could be differenced to expose a small group. The approved "N considered, 0 admitted" line can never be shown.

**Owner's selected answer (verbatim):** "\"Not admitted\" plus the reason (Recommended)"

**Change:** the dashed not-admitted column shows the "Not admitted" chip and one line, "Canvas joins only after owner approval.", with no counts. `approved.html` is unchanged; this amendment overrides its not-admitted column copy.
