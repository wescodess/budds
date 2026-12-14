# M2-A In-session grounded tutor: design decision

Track: M2-A (In-Session Grounded Tutor Sidekick, backend `#888`). Approved mockup: [`approved.html`](./approved.html) (byte-identical copy of `01-margin-companion.html` from branch `design/m2-a-in-session-tutor-concepts`, commit `bdd69ea6`).

**Chosen:** Concept 1 — Margin Companion (Round 1, [`approved.html`](./approved.html)). Pairs the primary Left Editorial Study Void (session phase strip, pauseable study timer, prompt sheet with inline citation pills, collapsible pinned `T0` source excerpts, and persistent reload-safe working draft) with a calm Right Editorial Margin Companion Rail (`Grounded tutor · T0 scope only`). Preserves primary lesson focus without modal takeover, chat-drawer clutter, or card-soup while keeping explanation modes, diagrams, progressive hints, independent-proof handoff, and safe partial session exit within steady side-by-side reach.

**Rejected (Round 1):**
- [Concept 2 — Coaching Dock](./rejected-1-coaching-dock.html) (`02-coaching-dock.html`): Single-column Void with a bottom coaching dock preserves full horizontal width, but competes vertically with the learner's working draft and forces repeated opening/closing to cross-reference hints or diagrams.
- [Concept 3 — Inline Lens](./rejected-1-inline-lens.html) (`03-inline-lens.html`): Centered reading sheet with in-flow inline lens interleaves tutor turns inside the prompt column, creating vertical scroll drift between prompt, draft, and tutor notes.
- [Concept 4 — Dual Study Desk](./rejected-1-dual-study-desk.html) (`04-dual-study-desk.html`): Collapsible 55/45 split desk with a bottom status ledger gives equal visual weight to the tutor pane rather than keeping the primary lesson void dominant.
- [Concept 5 — Coaching Ledger](./rejected-1-coaching-ledger.html) (`05-coaching-ledger.html`): Left quiet session status rail with a chronological notebook coaching ledger optimizes for retrospective transcript reading rather than calm live side-by-side drafting.

**Approval:**
- **Approval type:** Explicit human owner visual approval (Round 1, no follow-up rounds required).
- **Exact owner words (`2026-12-14`):** `"For the uis, margin and split deck"` followed by `"Approve both as-is"`.

**Date:** 2026-12-14

**Model routing note:** Generated on `antigravity / gemini-4-neon` (`thought_level: "xhigh"`) under the active temporary Opus-OFF override with the 5-Point Neon Opus-Bar Protocol; explicit human visual approval was issued directly by the owner.

## Implementation contract notes

### Calm Warm Focus 6 in-session actions & flows
The approved Margin Companion anchors six bounded in-session tutor and session-safety flows without turning the Void into a freeform chat box:
1. **Explain simpler:** Reframes the concept using concrete natural-frequency or plain-language intuition grounded in pinned `T0` sources.
2. **Go deeper:** Expands formal mathematical/symbolic reasoning grounded in pinned `T0` sources without disclosing held-out assessment answers.
3. **Show diagram:** Renders a grounded visual flow diagram inside the margin rail with an accessible `<details>` text summary and horizontal-scroll hint when needed.
4. **4-Tier Progressive Hint Ladder (`H1 · Question`, `H2 · Strategy`, `H3 · Partial Example`, `H4 · Worked Solution`):** Unlocks one rung at a time, displays an explicit neutral `Assisted` pill (`had-help-pill`) on the prompt sheet whenever help is revealed, and never awards independent mastery credit for assisted steps.
5. **Revise before answer + Try a fresh independent problem:** Encourages revising the learner's own working draft first, then provides a clean uncontaminated ramp (`Fresh independent problem active`) that resets hints and isolates unseen independent proof.
6. **Safe Partial End Session (`End session`):** Calmly replaces the right margin rail with a zero-penalty pause receipt (preserving session phase, working draft, and active study minutes) while keeping the learner's working draft visible on the left.

### Source-grounded citation chips & offline resilience
- Every tutor explanation, diagram caption, and hint that cites source material renders inline `[1]`/`[2]` citation chips wired to the collapsible **Pinned T0 sources** drawer (`T0 scope only`).
- Worst-case offline/retrying recovery displays a calm status banner in the margin rail (`Tutor connection interrupted · Retrying`) with `Retry tutor now` while keeping the learner's working draft, active study time, and pinned `T0` excerpts accessible locally.

### Learn Standard `#20` & isolation guardrails
- **Zero assessment leakage:** Never display held-out answer keys, private rubrics, grading criteria, or sibling unseen assessment items in any tutor prose, diagram source/description, revision checkpoint, or fallback payload.
- **Uncontaminated independent proof:** Assisted hint usage is tracked explicitly (`Assisted`) and clearly separated from unassisted independent checks; guided tutor interactions never grant independent mastery rungs.

### Visual tokens & responsive parity
- **Warm Focus semantic tokens only:** Uses `--background`, `--card`, `--border`, `--input`, `--foreground`, `--muted-foreground`, `--primary`, `--primary-foreground`, `--source-highlight`, and status semantic tokens with full dark and light theme parity and WCAG 2.1 AA contrast. Zero raw hardcoded hex overrides, gradients, drop shadows, or generic card-soup.
- **Responsive mobile drawer/sheet parity:** Collapses cleanly across desktop (`1200px`), phone (`390px`), and narrow mobile (`320px`) widths with a `Jump to tutor margin` / mobile stacked drawer/sheet flow preserving keyboard focus retention across async swaps and `min-h-11` touch targets.

## Building it

Before writing any UI code for the M2-A in-session grounded tutor, the implementer must read this file (`decision.md`) and [`approved.html`](./approved.html) first. Verify dark and light themes across desktop (`1200px`), `390px`, and `320px` viewports across all six states (`Active Tutor`, `Hint Ladder`, `Diagram`, `Safe Exit`, `Empty Tutor`, and `Worst-Case` offline recovery), then run the Design Climb [fidelity mode](../climb.md#modes) against `approved.html`.
