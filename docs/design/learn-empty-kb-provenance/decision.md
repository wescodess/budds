# Empty-KB cold-start and T0/T1/T2 provenance: design decision

Issues: [#484](https://github.com/wescodess/budds/issues/484), [#816](https://github.com/wescodess/budds/issues/816), part of [#813](https://github.com/wescodess/budds/issues/813) and [#355](https://github.com/wescodess/budds/issues/355). Contract inputs: [#482](https://github.com/wescodess/budds/issues/482), [ADR-0009](../../adr/0009-allow-labelled-model-knowledge-as-a-teaching-tier.md), [ADR-0011](../../adr/0011-use-a-budgeted-source-discovery-waterfall.md), [ADR-0014](../../adr/0014-reserve-search-charges-before-dispatch.md), [#642](https://github.com/wescodess/budds/issues/642), [#362](https://github.com/wescodess/budds/issues/362). Approved mockup: [`approved.html`](./approved.html).

**Chosen:** Concept 3 — Evidence Strip (round 2, [`approved.html`](./approved.html)). Renders a single-column reading workspace anchored by a slim top Provenance Strip and an expandable **Inspect sources** tray, keeping `T0` verified sources, `T1` web candidates, and `T2` model-bridge explanations visually and epistemically distinct without sidebars or layout clutter. Incorporates the owner's Round 1 refinements: synchronized `T1 -> T0` acceptance both inline beneath `T1` blocks and inside the Sources tray, auto-opening exploratory `T2` overview during active 4-lane discovery with calm pause/skip controls, and persisted editable Void intent from `"Help me scope this"`. Collapses cleanly across desktop (`1280px`), phone (`390px`), and narrow mobile (`320px`) widths in dark and light themes.

**Rejected (round 1):** [Concept 1 — Quiet Desk](./rejected-1-quiet-desk.html), [Concept 2 — Source Rail](./rejected-1-source-rail.html), [Concept 3 — Evidence Strip (Round 1)](./rejected-1-evidence-strip.html) (refined into Round 2 with the three owner decisions below), [Concept 4 — Dialogue Studio](./rejected-1-dialogue-studio.html), [Concept 5 — Evidence Drawer](./rejected-1-evidence-drawer.html).

**Approval:**
- **Round 1 owner selection (`2026-12-09`):** `"1. 3"` and `"2. Both, auto-open, persist"` — selected Concept 3 — Evidence Strip; requested `T1 -> T0` acceptance both inline and inside the Sources tray, auto-opening exploratory `T2` overview during discovery wait, and persisting `"Help me scope this"` answers as editable Void intent.
- **Round 2 owner reaction before evidence (`2026-12-09`):** `"I’m okay with it"`.
- **Round 2 explicit approval after concept-check evidence and held objections `F-02`, `F-04`, `F-07` (`2026-12-09`):** `"Approve as-is"`.

**Date:** 2026-12-09

**Model routing note:** Owner explicitly authorized `antigravity/gemini-4-neon` (`thought_level: "high"`) in place of Opus 5.5 on `2026-12-09` while Claude subscription billing was paused (`"Use neon in place of opus"`).

## Contract summary

### Folderless cold-start creation
- Learners with an empty knowledge base start directly inside a folderless Void (`0 study sources · Folder optional`) without being forced to upload a file or fabricate an accepted Blueprint first.
- `"Help me scope this"` captures the learner's goal, background, and focus, and persists those answers as an editable Void intent line beneath the Void title across discovery, lesson, measurement, and recovery states.

### Active 4-lane discovery waterfall
- Runs the budgeted waterfall in order: `1. Shared packs`, `2. Open OER`, `3. Citations`, `4. Web search` ([ADR-0011](../../adr/0011-use-a-budgeted-source-discovery-waterfall.md), [ADR-0014](../../adr/0014-reserve-search-charges-before-dispatch.md)).
- Auto-opens an exploratory `T2` model-bridge overview while lanes run so the learner reaches actual teaching immediately, paired with calm pause/skip controls so learners can wait for sources or read at their own pace.

### Strict T0 / T1 / T2 visual and epistemic separation
- **`T0` (Accepted study source):** Marked with the `--learn-success` green outer rail, prominent amber `[1]` citation pill, and verified source passage. Only `T0` sources can back authoritative mastery measurement.
- **`T1` (Unverified web candidate):** Shown with fetched excerpt, external source link, and live-synced `+ Accept into study sources` action available both inline beneath the `T1` block and inside the expandable **Inspect sources** tray. Accepting promotes the source to `T0` in both places with one filled amber primary action per view.
- **`T2` (Model bridge):** Styled with a dashed neutral left-bar, explicit `"Not source-checked · model bridge"` provenance label, and `"Analogy only · never awards mastery"` boundary ([ADR-0009](../../adr/0009-allow-labelled-model-knowledge-as-a-teaching-tier.md)). Never silently blends with `T0` or `T1`.

### Honest zero-mastery and recovery states
- **Not yet measurable (`0` accepted sources):** Displays an explicit `"Not yet measurable · 0 accepted sources"` state with an optional ungraded exploratory check rather than a fake passed or failed check.
- **Exhausted discovery, budget, rights-loss, and timeout recovery:** Provides clear recovery paths when discovery budget is spent, a previously cited source loses access/rights, or a search lane times out ([#482](https://github.com/wescodess/budds/issues/482), [ADR-0009](../../adr/0009-allow-labelled-model-knowledge-as-a-teaching-tier.md), [ADR-0011](../../adr/0011-use-a-budgeted-source-discovery-waterfall.md), [ADR-0014](../../adr/0014-reserve-search-charges-before-dispatch.md)), allowing learners to add their own source, keep exploring under `T2`, or retry within budget.

### Hard guardrails and rollout boundary
- **Zero assessment leakage:** Never display numeric mastery percentages, rubrics, grading weights, or held-out answer keys ([#362](https://github.com/wescodess/budds/issues/362)).
- **Warm Focus semantic tokens only:** Uses `--background`, `--card`, `--border`, `--foreground`, `--muted-foreground`, `--primary`, `--primary-foreground`, `--learn-success`, `--learn-attention`, `--learn-error`, and `--learn-focus-ring` with dark and light theme parity verified across `1280px`, `390px`, and `320px`.
- **Capability boundary:** Ships behind the default-off Phase G capability flag (`HAS_PHASE_G_CAPABILITIES = false`) preserving capability-off parity ([#642](https://github.com/wescodess/budds/issues/642)) with zero production activation.

## Design Climb: learn-empty-kb-provenance, concept check

- Baseline: `4ee4aa99` (`origin/dev`)
- Target: none (concept check)
- Rubric: `docs/design/climb.md` at `43cf2731`
- References: none
- Noise: not needed (concept check)

| Round | Judge | Model | Effort | Commit | Scores | Findings | Dismissals |
|---|---|---|---|---|---|---|---|
| 1 | Neon | gemini-4-neon | high | `d4cba57d` → fixed at `813a8e84` | - | Fixed at `813a8e84`: `F-01` high, `F-03` high, `F-05` high, `F-06` medium, `F-08`..`F-11` low. Held `changes concept` objections presented to owner before approval: `F-02` high (inline T1 primary button weight), `F-04` high (mobile fold depth), `F-07` medium (no bottom continuation bar in State 3). | `F-06` partial (`"model bridge"` phrasing kept per explicit provenance clarity requirement). |

- Automated checks at final commit: `pnpm design:capture learn-empty-kb-provenance` 6/6 green (`0` violations, `0` incomplete)
- Result: concept check complete (Round 2 `813a8e84`)
- Human reaction: `"I’m okay with it"`
- Explicit approval: `"Approve as-is"` (`2026-12-09`)
- Accepted at first presentation (Round 2): yes
- Rounds to approval: 2

## Building it

Before writing any UI code for [#816](https://github.com/wescodess/budds/issues/816), the implementer must read this file (`decision.md`) and [`approved.html`](./approved.html) first. After building, verify dark and light themes across desktop (`1280px`), `390px`, and `320px` viewports across all empty-start, active discovery, lesson (`T0`/`T1`/`T2` + Sources tray + inline accept), not-yet-measurable, and recovery states, and run the Design Climb [fidelity mode](../climb.md#fidelity-and-revamp-rounds) against `approved.html` using `docs/design/surfaces/learn-empty-kb-provenance.json` as `TARGET`.
