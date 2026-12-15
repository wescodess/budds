# M3-C Personal University landing, starter tracks & pricing: design decision

Track: M3-C (Budds Personal University Public Front Door — Personal University / Open Education Harness positioning, integrated 4-modality & 4-lane BYO-AI showcase, 10 Flagship Public CC-licensed Starter Tracks, and honest 3-tier Monthly/Annual harness pricing). Approved mockup: [`approved.html`](./approved.html) (byte-identical copy of `01-university-prospectus.html` from branch `design/m3-c-landing-pricing-concepts`, commit `3192e53ce4f1d792f16bad1170605ee991059230`).

**Chosen:** Round 1 — Concept 1 (`University Prospectus & Interactive Syllabus`, [`approved.html`](./approved.html)). Pairs a dignified editorial Personal University thesis and instant topic entry with a live interactive syllabus specimen (`T0` OER excerpt, `45m/25m/15m Minimum Day`, `H1–H4` progressive hints, `7d->14d->30d` mastery ladder), followed by a hairline 4-modality strip, a 2×2 4-Lane BYO-AI board, the 10 Flagship Public Starter Tracks catalog + inspectable dossier, a 3-column Monthly/Annual pricing ledger (`Explorer $0 / Harness Pro $10/mo ($89/yr) / Studio $22/mo ($199/yr)`), and a calm prospectus FAQ.

**Rejected (Round 1):**
- [Concept 2 — Interactive Void-First Front Door](./rejected-1-void-first-front-door.html) (`02-void-first-front-door.html`): Dropped visitors straight into a simulated Void session before establishing the Personal University thesis, open-source evidence model, and 4-lane BYO-AI positioning.
- [Concept 3 — Manifesto & Monograph Editorial Scroll](./rejected-1-monograph-editorial-scroll.html) (`03-monograph-editorial-scroll.html`): Long-form essay cadence felt scholarly, but delayed interactive proof of the syllabus, starter tracks, and transparent pricing ledger too far down the page.
- [Concept 4 — Split Showcase & Track Directory](./rejected-1-split-showcase-directory.html) (`04-split-showcase-directory.html`): Directory-led split framing emphasized browsing catalog rows over showing how a single source-grounded session actually works end-to-end.
- [Concept 5 — Architectural Index & Honest Cost Calculator](./rejected-1-architectural-index-calculator.html) (`05-architectural-index-calculator.html`): Cost-calculator-first framing centered pricing mechanics ahead of learning substance and diluted the Personal University editorial voice.

**Approval:**
- **Approval path:** `explicit owner selection` (Round 1, no follow-up rounds required).
- **Exact owner words (`2026-12-14`):** `"1"`.

**Date:** 2026-12-14

**Model routing note:** Generated on `antigravity / gemini-4-neon` (`thought_level: "xhigh"`) under the active temporary Opus-OFF override with the 5-Point Neon Opus-Bar Protocol; verified `150/150` Playwright + `@axe-core/playwright` + `checkLayout` passes (`1200px`/`390px`/`320px`, Dark/Light, all 5 states).

## Implementation contract notes

### Personal University & Open Education Harness positioning
- **Hero & instant topic entry:** Leads with Budds' **Personal University / Open Education Harness** thesis (`Your personal university, built on real sources.`) and an immediate topic entry bar alongside an interactive syllabus specimen demonstrating grounded `T0` OER excerpts, `45m / 25m / 15m Minimum Day` pacing, `H1–H4` progressive hints, and the `7d -> 14d -> 30d` demonstrated mastery ladder.
- **Integrated 4-modality strip & 2×2 4-Lane BYO-AI board:** Presents all four Budds study surfaces feeding one shared capability map (hairline 4-modality strip) and explains all four AI harness lanes (`Open-Weight Default`, `Local Companion & ACP Bridge`, `Remote MCP`, and `BYOK / OpenRouter OAuth PKCE`) in a calm 2×2 hairline board ("Bring your own AI — or start on built-in open-weight defaults").

### 10 Flagship Public Starter Tracks catalog & dossier
- **Exact 10 CC-licensed Starter Tracks:** Renders the exact 10 curated CC-licensed public starter tracks with inspectable syllabus dossiers (`Track Preview` state), explicit license/OER provenance, and zero fabricated student testimonials, customer logos, or dark-pattern urgency counters.

### Transparent 3-tier Monthly/Annual pricing ledger
- **Exact tiers & pricing:** Three-column hairline pricing ledger with accessible Monthly / Annual billing toggle (`Monetize the harness, not token markup`):
  - **Explorer:** `$0`
  - **Harness Pro:** `$10/mo` (`$89/yr` annual)
  - **Studio:** `$22/mo` (`$199/yr` annual)
- **Honest footnotes & FAQ:** Includes the explicit metered top-up and Teams footnote alongside the prospectus FAQ covering BYOK token passthrough, OER provenance, and data portability.
- **M3 Personal University scope alignment (`2026-12-14` owner Option 1 decision):** Tier 3 Sandboxed Void Lab (`sandbox.budds.app` iframe applets) is **deferred out of Milestone M3** in favor of the Personal University harness approach. When building the M3-C production landing and pricing UI, omit any `Tier 3 Sandboxed Void Lab` / `sandbox.budds.app` bullet copy from the Harness Pro tier list and feature copy so public promises stay 100% truthful to what ships in M3.

### Signed-in vs. guest CTA parity & Warm Focus craft
- **Auth-aware CTA parity:** Guest state presents clear start/preview CTAs without dead ends; `Signed-In Learner` state swaps hero and header CTAs cleanly to resume the learner's active Personal University desk without rendering duplicate sign-up prompts or flashing unconfirmed access states.
- **Warm Focus semantic tokens only:** Zero raw hardcoded hex values, zero `100vh`/`100dvh` viewport traps, zero SaaS gradients or generic card-soup, full dark and light theme parity, WCAG 2.1 AA contrast, keyboard focus retention across billing/track/state toggles, and clean worst-case text wrapping down to `320px`.

## Building it

Before writing any UI code for the M3-C Personal University landing, starter tracks, and pricing surface, the implementer must read this file (`decision.md`) and [`approved.html`](./approved.html) first. Verify dark and light themes across desktop (`1200px`), `390px`, and `320px` viewports across all five states (`Full Landing + Monthly`, `Annual Billing`, `Track Preview`, `Signed-In Learner`, and `Worst-Case Stress`), then run the Design Climb [fidelity mode](../climb.md#modes) against `approved.html`.
