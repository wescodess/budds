# M3-B AI Harness & Connections (BYOK settings): design decision

Track: M3-B (AI Harness & Connections — 4-Lane BYO-AI configuration, OpenRouter OAuth PKCE, encrypted direct keys, Local Companion / ACP Bridge, Remote MCP Connector & instant fail-closed revocation). Approved mockup: [`approved.html`](./approved.html) (byte-identical copy of `02-split-harness-workbench.html` from branch `design/m3-b-byok-harness-settings-concepts`, commit `a6336b547f3f2750b4bdb90915fa23797604b3c9`).

**Chosen:** Round 1 — Concept 2 (`Split Master-Detail Harness Workbench`, [`approved.html`](./approved.html)). Extends Budds' owner-approved Split-Horizon Desk grammar ([`learn-m2-daily-loop`](../learn-m2-daily-loop/decision.md)) with a quiet `316px` left Lane Index Rail — showing the active default lane, live 4-lane health indicators, and the pinned Convex mastery/evidence authority guarantee — paired with a spacious right lane configuration inspector that renders one lane's credentials, scopes, pairing flow, or revocation controls cleanly at a time.

**Rejected (Round 1):**
- [Concept 1 — Quiet Editorial Ledger](./rejected-1-quiet-editorial-ledger.html) (`01-quiet-editorial-ledger.html`): Single-column editorial ledger stacked all four lanes vertically, adding scroll distance when comparing lane health, switching default routing, or inspecting MCP tool scopes.
- [Concept 3 — Task-First Routing Matrix & Credential Vault](./rejected-1-task-routing-matrix-vault.html) (`03-task-routing-matrix-vault.html`): Matrix-first layout foregrounded per-task routing overrides over clear lane ownership and made initial pairing and key-vault status harder to scan calmly.
- [Concept 4 — Guided Setup Folio](./rejected-1-guided-setup-folio.html) (`04-guided-setup-folio.html`): Stepwise wizard folio worked well for first-time onboarding, but added friction for returning learners managing multiple active lanes, rotations, or quick fail-closed revocations.
- [Concept 5 — Compact Command Console & Security Audit Sheet](./rejected-1-compact-command-console.html) (`05-compact-command-console.html`): Dense console aesthetic felt closer to an infrastructure admin tool than Budds' quiet Warm Focus personal study workspace.

**Approval:**
- **Approval path:** `explicit owner selection` (Round 1, no follow-up rounds required).
- **Exact owner words (`2026-12-14`):** `"2"`.

**Date:** 2026-12-14

**Model routing note:** Generated on `antigravity / gemini-4-neon` (`thought_level: "xhigh"`) under the active temporary Opus-OFF override with the 5-Point Neon Opus-Bar Protocol; verified `150/150` Playwright + `@axe-core/playwright` passes (`1200px`/`390px`/`320px`, Dark/Light, all 5 states).

## Implementation contract notes

### Four Harness Lanes inside the Split Master-Detail Workbench
The `316px` left Lane Index Rail keeps all four lanes scannable with live status indicators and a single active default marker while the right inspector isolates configuration for the selected lane:
1. **`web_open_weight` (Budds Open-Weight Default):** Built-in zero-config baseline lane that works immediately on first visit and serves as the guaranteed automatic fallback whenever another lane is disconnected, revoked, or unavailable.
2. **`budds_bridge` (Local Companion & ACP Bridge):** Supports local companion / ACP pairing status, loopback heartbeat verification, pairing code / lifecycle state (`Connecting / Pairing`), and explicit disconnect controls without exposing raw local daemon secrets.
3. **`remote_mcp` (Remote MCP Connector at `mcp.budds.app`):** Configures remote MCP client access against `mcp.budds.app` with the **8 frozen `budds.harness-mcp.v1` tools**, explicit read/write scope visibility, client token issuance/rotation, and instant revocation.
4. **`byok_openrouter` (BYOK & OpenRouter OAuth PKCE):** Supports 1-click **OpenRouter OAuth PKCE** connection alongside **AES-GCM encrypted write-only direct API keys** (masked after save, never re-read in plaintext to the browser) and an explicit **Zero Data Retention (ZDR)** toggle.

### Convex authority invariant & fail-closed revocation
- **Pinned Convex mastery & evidence authority:** Across every lane (including local bridge, remote MCP, and BYOK), the left rail and inspector explicitly preserve the architectural invariant that **Convex remains the sole authority for mastery ladders, `T0` evidence, rights-withdrawal enforcement, and Learn Standard `#20` isolation** — external models and MCP clients never bypass server-side scoring or access gates.
- **Instant fail-closed token/key revocation:** Revoking or rotating any BYOK key, OpenRouter grant, Bridge pairing, or MCP token invalidates the credential fail-closed immediately, renders clear confirmation/recovery messaging (`Revoke / Rotate` and `Error / Worst-Case` states), and falls back cleanly to `web_open_weight` (Open-Weight Default) with zero stranded sessions or silent credential reuse.
- **M3 Personal University scope alignment (`2026-12-14` owner Option 1 decision):** Tier 3 Sandboxed Void Lab (`sandbox.budds.app`) is deferred out of M3; omit Void Lab routing mentions in production M3-B copy and frame lane routing around Personal University study sessions, local code labs (`budds_bridge`), Remote MCP, and BYOK/OpenRouter.

### Visual tokens, accessibility & responsive parity
- **Warm Focus semantic tokens only:** Uses `--background`, `--card`, `--border`, `--input`, `--foreground`, `--muted-foreground`, `--primary`, `--primary-foreground`, and semantic status tokens with zero raw hardcoded hex values, zero `100vh`/`100dvh` viewport traps, dark/light parity, and WCAG 2.1 AA contrast.
- **Mobile `Browse lanes` disclosure parity:** On narrow viewports (`390px` / `320px`), the `316px` left Lane Index Rail collapses cleanly into a keyboard-accessible `Browse lanes` disclosure control matching Budds' Split-Horizon mobile pattern, preserving focus retention across lane/state swaps and `min-h-11` interactive touch targets.

## Building it

Before writing any UI code for the M3-B AI Harness & Connections settings surface, the implementer must read this file (`decision.md`) and [`approved.html`](./approved.html) first. Verify dark and light themes across desktop (`1200px`), `390px`, and `320px` viewports across all five states (`Connected Multi-Lane`, `First-Time Default`, `Connecting / Pairing`, `Revoke / Rotate`, and `Error / Worst-Case`), then run the Design Climb [fidelity mode](../climb.md#modes) against `approved.html`.
