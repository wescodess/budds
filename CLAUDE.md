<!-- convex-ai-start -->
This project uses [Convex](https://convex.dev) as its backend.

When working on Convex code, **always read `convex/_generated/ai/guidelines.md` first** for important guidelines on how to correctly use Convex APIs and patterns. The file contains rules that override what you may have learned about Convex from training data.

Convex agent skills for common tasks can be installed by running `npx convex ai-files install`.
<!-- convex-ai-end -->

## Auth Setup

Auth uses Better Auth running on Convex HTTP actions (`convex/auth.ts` + `convex/http.ts`).
`@onmax/nuxt-better-auth` runs in SSR mode (`clientOnly: false`) — the Nuxt server validates sessions via the auth proxy (`server/api/auth/[...].ts`) which forwards to Convex. A server middleware (`server/middleware/convex-token.ts`) fetches Convex JWT tokens during SSR so authenticated queries can run server-side.

Required Convex env vars (set via `npx convex env set`):
- `NUXT_BETTER_AUTH_SECRET` (`BETTER_AUTH_SECRET` is accepted for local development)
- `SITE_URL` (Nuxt app origin, e.g. `http://localhost:3002`)
- `CONVEX_SITE_URL` (Convex HTTP URL)
- `GOOGLE_CLIENT_ID`
- `GOOGLE_CLIENT_SECRET`

Google OAuth redirect URI must point to `${CONVEX_SITE_URL}/api/auth/callback/google`.

## Testing

- `pnpm test` — Convex integration + server tests (edge-runtime/node)
- `pnpm test:component` — Vue component tests (nuxt environment + happy-dom)
- Component tests use `@nuxt/test-utils` with `mountSuspended`
- Convex tests use `convex-test` with `convexTest(schema, modules)`

## Agent skills

Before an implementation PR is ready or merged, have the orchestrator run [review-gate](.agents/skills/review-gate/SKILL.md) under the **Lean Beta Reset** (1–2 run review cap, `<= 3` concurrent PRs, prune merged worktrees promptly) and record its review ledger at the final PR head:
- **4 Real Beta Safety Invariants (`#642` Trim — ONLY block merges to `dev` on these):** (1) no cross-user or Learn Standard `#20` leaks (no answer keys, rubrics, grading criteria, or other learners' data); (2) `$25/mo` Exa reservation ceiling & canonical rights-withdrawal fail-closed (no runaway spend, no serving withdrawn/suppressed sources); (3) green CI (`20/20`) & additive-only schema (no broken builds, no destructive index/table changes); (4) feature works end-to-end (real registered entrypoints wired cleanly, no runtime/UI crashes). **Ban on Scope Hydra:** do NOT spawn new blocking `#642` sub-tickets for theoretical multi-fault chains (interrupted 1-row migrations across 73+ owners, single-flag mid-migration rollbacks, legacy byte-trim differences); group genuine low-impact `P2-low`/`P3` items as non-blocking bullets on `#843` (`Post-Beta Hardening`).
- **Dev, fixes & temporary UI/UX routing (`antigravity`/`gemini-4-neon`; Opus temporarily OFF):** `claude-opus-5-5` is temporarily **OFF** on both `claudeAgent` and `antigravity` until the owner explicitly re-enables Opus. All dev, fixes, and UI/UX work currently route to `antigravity`/`gemini-4-neon`: use **`thought_level: "xhigh"`** with the mandatory **5-Point Neon Opus-Bar Protocol** ([neon-dev-guardrails.md](docs/agents/neon-dev-guardrails.md#5-point-neon-opus-bar-protocol)) for UI/UX design concepts, new components/screens, visual polish, and complex cross-surface `app/**` <-> Convex wiring, and **`thought_level: "high"`** for localized backend, docs, and small fixes (`<= 30` non-test lines fixed directly in the worktree). Every `gemini-4-neon` task must read [docs/agents/neon-dev-guardrails.md](docs/agents/neon-dev-guardrails.md) pre-flight, run `pnpm typecheck:convex`, ESLint, and targeted tests before pushing, and include a `G-01`..`G-08` Guardrail Self-Audit before invoking Stage A review; fix small review findings (`<= 30` non-test lines) directly in the worktree rather than spawning a fixer delegate; promote confirmed review findings into automated tests/lint/ratchet/build-artifact assertions first, then update the ledger only for genuinely new error classes.
- **5-Point Neon Opus-Bar Protocol (mandatory for Neon UI/UX & complex cross-surface work):** (1) read `DESIGN.md`, `docs/agents/design-skills.md`, and any existing `docs/design/<slug>/approved.html` + `decision.md` before editing; (2) enforce semantic design tokens (no raw hardcoded hex), Budds quiet editorial hierarchy (no generic AI card-soup or unapproved tabs), dark + light parity, and genuine layout/mental-model divergence across 5 `ui-design-gate` concepts; (3) render & visually inspect output across desktop (`1200px`) + mobile (`390px`/`320px`) and dark + light (`pnpm design:capture` / `html_preview` + screenshot inspection), verifying WCAG 2.1 AA contrast, keyboard focus retention across async swaps, `0` console errors, and worst-case states (empty, long text, error/recovery, rapid clicks), completing at least **1 self-critique polish pass** before push/delivery; (4) write an explicit **User-Journey Seam Trace** (`user action -> composable -> registered Convex/HTTP entrypoint -> DB/rights check -> UI hydration/error/empty -> reload/reset`) alongside `G-01`..`G-08` self-audit + mutation/revert proof + CI-env `NUXT_PUBLIC_CONVEX_URL` / pending-access CTA disable / client-to-validator contract checks; (5) promote any recurring review misses into [docs/agents/neon-dev-guardrails.md](docs/agents/neon-dev-guardrails.md).
- **Stage A (every PR):** Run **`1×` (NOT `2×` parallel) `codex`/`gpt-6.1-sol`** at **`reasoningEffort: "max"`** for full code/runtime reviews and **`reasoningEffort: "high"`** for narrow fix deltas (`<= 30` non-test lines) and docs-only PRs (NEVER `"ultra"` on routine PRs) using the mandatory **7-Point Astra-6.3-Style Daybreak-Safe Review Protocol** ([review-brief-template.md](docs/agents/review-brief-template.md#tuned-sol-61-gpt-61-sol-7-point-astra-63-style-daybreak-safe-review-protocol)) with immediate fallback to `codex`/`gpt-6.3-astra @ high` if Daybreak triggers. Follow-up fixes touching only tests, docs, or `<= 30` non-test lines verify via targeted tests + CI (or `1×` focused `gpt-6.1-sol @ high` delta check if runtime logic changed) without restarting a full review loop (hard cap: **2 fix cycles** per PR, then escalate).
- **Stage B (`codex`/`gpt-6.3-astra` — high-risk gates ONLY):** **SKIP Stage B completely** on ordinary feature, UI, bugfix, and docs PRs once `1× Tuned gpt-6.1-sol` (`"max"` full code/runtime, `"high"` docs-only) + CI (`20/20`) are green. Run **`1× codex`/`gpt-6.3-astra` @ `high`** (`"xhigh"` only for schema/auth) **ONLY** on high-risk auth, security/privacy isolation (`#20`), schema, or release-gate PRs. Reserve **`"ultra"`** strictly for the final integrated pre-release **`#817`** audit — NEVER on routine per-PR reviews. Follow the skill's model routing, stop rules, and escalation requirements.

### UI design and routing

Before new UI/UX or a material visual or interaction change, run [ui-design-gate](.agents/skills/ui-design-gate/SKILL.md): show five visual concepts and wait for the human dev to choose one and confirm satisfaction before UI code starts. Human visual approval remains strictly mandatory and is never bypassed by the temporary model override.
**Temporary Neon-only override:** `claude-opus-5-5` is temporarily **OFF** on both `claudeAgent` and `antigravity` until the owner explicitly re-enables Opus; all dev, fixes, and UI/UX work currently run on `antigravity`/`gemini-4-neon` (`thought_level: "xhigh"` with the 5-Point Neon Opus-Bar Protocol for UI/UX and complex cross-surface `app/**` <-> Convex wiring; `thought_level: "high"` for localized backend, docs, and small fixes `<= 30` non-test lines). **Standing default (once Opus is re-enabled by the owner):** UI/UX work, including UI fixes, returns to Opus 5.5 (`claudeAgent`, `claude-opus-5-5`), subject only to the narrow exceptions in [ui-design-gate](.agents/skills/ui-design-gate/SKILL.md#model-routing) (explicit current-directive owner override for UI implementation or UI fixes, and read-only Gemini 4 Neon screenshot judging under the [Design Climb](docs/design/climb.md); judge output is never approval), and non-UI Neon quota exhaustion resumes the approved fallback ladder (`antigravity`/`gemini-4-neon` -> `antigravity`/`claude-opus-5-5` -> `claudeAgent`/`claude-opus-5-5`, paced at `<= 5` active Neon runs across all hosts). Follow the skill's routing and approval rules.

### Design skills

For UI design, critique, copy, accessibility, or visual assets, read [docs/agents/design-skills.md](docs/agents/design-skills.md) for skill selection and compatibility with `DESIGN.md`.

### Issue tracker

Issues and specs are tracked in GitHub Issues for `wescodess/budds`. See `docs/agents/issue-tracker.md`.

### Triage labels

The repository uses the default Matt Pocock triage-label vocabulary. See `docs/agents/triage-labels.md`.

### Domain docs

The repository uses a single-context domain-doc layout. See `docs/agents/domain.md`.

### Learn standards and review briefs

- [Neon dev guardrails](docs/agents/neon-dev-guardrails.md) for pre-flight anti-regression checks (`G-01`..`G-08`), the 5-Point Neon Opus-Bar Protocol, and pre-push self-audits on every `gemini-4-neon` development, fix, or UI/UX task.
- [Learn standards](docs/agents/learn-standards.md) for implementing or reviewing Learn measurement and the Void. Cite rules by number.
- [Review brief template](docs/agents/review-brief-template.md) for dispatching a review.
