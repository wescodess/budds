---
name: ui-design-gate
description: Require human visual approval before a new component, page, screen, layout, flow, or material visual or interaction change. If unsure, apply this gate.
---

# UI design gate

Run this gate before any new UI/UX implementation. Pure refactors with no visible change and bug fixes restoring an already-approved design are exempt. UI fixes still follow the model routing below, and each one after approval goes in the [miss log](../../../docs/design/misses.md).

Batch related components on one surface into one gate; do not ask for five ideas per button. Keep independent non-UI work moving while the gate waits.

## Model routing

**Temporary active override (Opus OFF until owner re-enables):** `claude-opus-5-5` is temporarily **OFF** on both `claudeAgent` and `antigravity` until the owner explicitly re-enables Opus. While this override is active, **all dev, fixes, and UI/UX work** route to Gemini 4 Neon (`antigravity`, `gemini-4-neon`):

- Use **`target.options.thought_level: "xhigh"`** with the mandatory **5-Point Neon Opus-Bar Protocol** below (see also [neon-dev-guardrails.md](../../../docs/agents/neon-dev-guardrails.md#5-point-neon-opus-bar-protocol)) for UI/UX design concepts, new components/screens, visual polish, and complex cross-surface `app/**` <-> Convex wiring.
- Use **`target.options.thought_level: "high"`** for localized backend, docs, and small fixes (`<= 30` non-test lines fixed directly in the worktree).
- **Human visual approval under this gate remains strictly mandatory** and is never bypassed by the temporary model override.

**Standing default (once the owner re-enables Opus):** All UI/UX work returns to Opus 5.5 (`claudeAgent`, `claude-opus-5-5`, with `target.options.effort` chosen for complexity): design-system creation, ideas, iteration, implementation, browser comparison, and UI fixes. Other work goes to Gemini 4 Neon (`antigravity`, `gemini-4-neon`, with `target.options.thought_level` chosen for complexity). Under the standing default, two narrow exceptions apply: (1) Gemini 4 Neon may judge UI screenshots, read-only, under the [Design Climb](../../../docs/design/climb.md) (judge output is never approval); (2) for **UI implementation or UI fixes** (not new visual concept design or design-system creation), the owner may explicitly authorize a temporary non-Opus override in the current directive (visual approval still stays with the human dev).

If the current agent is not on the currently routed model (Gemini 4 Neon under the active Opus-OFF override, or Opus 5.5 once re-enabled outside the standing exceptions), stop that work and hand it back to the orchestrator for routing. If the required model is unavailable, report that blocker; do not substitute another model. Only the orchestrator talks to the human dev. Child agents return artifacts and options to it, then wait for the human's response through it.

### 5-Point Neon Opus-Bar Protocol (mandatory for Neon UI/UX & complex cross-surface work)

1. Read [DESIGN.md](../../../DESIGN.md), [docs/agents/design-skills.md](../../../docs/agents/design-skills.md), and any existing `docs/design/<slug>/approved.html` + `decision.md` before editing.
2. Enforce semantic design tokens (no raw hardcoded hex), Budds quiet editorial hierarchy (no generic AI card-soup or unapproved tabs), dark + light parity, and genuine layout/mental-model divergence across 5 `ui-design-gate` concepts.
3. Render and visually inspect output across desktop (`1200px`) + mobile (`390px`/`320px`) and dark + light (`pnpm design:capture` / `html_preview` + screenshot inspection), verifying WCAG 2.1 AA contrast, keyboard focus retention across async swaps, `0` console errors, and worst-case states (empty, long text, error/recovery, rapid clicks), completing at least **1 self-critique polish pass** before push/delivery.
4. Write an explicit **User-Journey Seam Trace** (`user action -> composable -> registered Convex/HTTP entrypoint -> DB/rights check -> UI hydration/error/empty -> reload/reset`) alongside the `G-01`..`G-08` self-audit + mutation/revert proof + CI-env `NUXT_PUBLIC_CONVEX_URL` / pending-access (`checkingAccess`) CTA disable / client-to-validator contract checks.
5. Promote any recurring review misses into [docs/agents/neon-dev-guardrails.md](../../../docs/agents/neon-dev-guardrails.md).

## Round 1

1. First determine whether the project has a design system: inspect design docs, theme tokens, and shared component libraries. Read the real component sources, screens adjacent to the surface, and any project design-skill guidance.
   - **Exists:** every concept, mockup, and build uses the app's real theme, tokens, typography, spacing, radii, components, and interaction patterns. For mockups and builds, prefer existing higher-level app components built from its base components when one fits the use case, otherwise use the app's base typed components (such as shadcn-vue components); compose something new from those base components only if neither fits. Compose mockups from those sources; invent no colours, tokens, or component styling. Flag any necessary addition explicitly in the proposal for human approval before use.
   - **None:** pause UI concepts and create the design system with the human first. The orchestrator and its UI-routed children (`antigravity / gemini-4-neon @ xhigh` with the 5-Point Neon Opus-Bar Protocol while Opus is temporarily OFF, or Opus 5.5 once re-enabled) do the audit, proposals, rendered options, and writing of the design doc and tokens, using `frontend-design` for direction and `design-system` for tokens, components, and patterns. The human only reacts, chooses, and approves. Resume this round only after explicit approval of the system.
2. Brainstorm and render exactly **5 genuinely different concepts**. Vary only layout, information hierarchy, or interaction, composed from the established system. Include enough surrounding context to judge the surface.
3. Give each concept a name, core idea, and trade-offs. State which concept you recommend and why.
4. Create self-contained HTML mockups outside app code. **M3+ Concept HTML Viewport Rule:** Avoid CSS `100vh` / `100dvh` units in concept HTML (use `min-height: 760px` / content-driven heights instead) so `html_preview` renders directly without viewport collapse. Run the climb's [concept check](../../../docs/design/climb.md#concept-check) on each one, and hold its critique until the dev has reacted. In T3 Code, the orchestrator shows every concept using `html_preview` then `html_render`. Elsewhere, produce HTML files and give the dev their absolute paths. Markdown-only proposals never count. This gate's five HTML concepts take precedence over `/prototype`'s default count and app-route approach.
5. Have the orchestrator ask the dev to pick one or several concepts, or say what to change. Wait for their response before refining.

## Iterate and approve

Combine and refine the dev's selections and feedback into the next round, with **up to 5 variations**. Render and present them in the same way. Continue until the human dev has picked **exactly one final option and explicitly said they are satisfied**. Picking several options or requesting changes means another round, not approval. Run the concept check on each round's options. Once a rework of an existing surface has narrowed to one direction, run the climb's [revamp mode](../../../docs/design/climb.md#modes) on it in HTML before presenting it. Log each correction in [misses.md](../../../docs/design/misses.md).

The orchestrator and child agents **NEVER** self-approve. Generic agent-auto-answer modes do not extend to this gate.

**Standing owner-authorized 10-min auto-approval policy (`2026-12-14`):** The orchestrator still generates all 5 genuinely different HTML concepts and sends them to the Executive Director (ED) / human owner (never self-approving). ED presents the concepts to the owner and issues approval either upon explicit owner selection or, under the owner's standing 10-minute authorization (`2026-12-14`), after `+4m` and `+8m` nudges and a `10m` timeout. Record the approval path (`explicit owner selection` or `standing 10-min owner-authorized ED auto-approval after +4m/+8m nudges`), exact approval wording or rationale, and approval date (`YYYY-MM-DD`) in `decision.md`. Outside this explicit owner-authorized ED flow, silence, a timeout, or an agent's own judgement is never approval.

## Record and build

On approval, save these required implementation inputs under `docs/design/<slug>/` and link both from the ticket:

- `approved.html`: the final HTML the dev approved.
- `decision.md`: what was chosen, what was rejected, the dev's exact approval words, and the approval date (`YYYY-MM-DD`).

Also save every option the dev saw and did not choose beside them as `rejected-<round>-<name>.html`. These become taste cases. Keep screenshots of other products out of them, because the repository is public.

Before any UI code starts, the implementer must read both files and the ticket's approval record. A missing record blocks UI implementation. If the design materially changes during the build, return to the dev through this gate and update the record after renewed approval.

## Check the build

Compare the finished UI with `approved.html` and the design system in a browser, including empty, loading, error, and mobile states, then run the climb's [fidelity mode](../../../docs/design/climb.md#modes). Record the comparison and the climb ledger in the ticket. Fix differences to match the approved design and system, or take them to the dev for approval before completing the UI ticket.
