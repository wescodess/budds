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

Before an implementation PR is ready or merged, have the orchestrator run [review-gate](.agents/skills/review-gate/SKILL.md) (development/fixes on `antigravity`/`gemini-4-neon` subject to `ui-design-gate`, with Hybrid Stage A pairs of `1× codex/gpt-6.3-astra + 1× Tuned codex/gpt-6.2-sol` using the 5-tweak Daybreak-safe brief and immediate `gpt-6.3-astra` fallback on any Daybreak abort, Tuned `codex/gpt-6.2-sol` for narrow delta re-checks with the same brief and fallback, and mandatory fresh independent cross-family Stage B sign-off on `codex/gpt-6.3-astra`) and record its review ledger at the final PR head. Every `gemini-4-neon` development or fix task must read [docs/agents/neon-dev-guardrails.md](docs/agents/neon-dev-guardrails.md) pre-flight and include a `G-01`..`G-08` Guardrail Self-Audit before invoking Stage A review; promote confirmed review findings into automated tests/lint/ratchet/build-artifact assertions first, then update the ledger for genuinely new error classes. Follow its model routing, stop rules, and escalation requirements.

### UI design and routing

Before new UI/UX or a material visual or interaction change, run [ui-design-gate](.agents/skills/ui-design-gate/SKILL.md): show five visual concepts and wait for the human dev to choose one and confirm satisfaction before UI code starts.
All UI/UX work, including UI fixes, runs on Opus 5.5 (`claudeAgent`, `claude-opus-5-5`), subject only to the narrow exceptions in [ui-design-gate](.agents/skills/ui-design-gate/SKILL.md#model-routing) (an explicit current-directive owner override for UI implementation or UI fixes, and read-only Gemini 4 Neon screenshot judging under the [Design Climb](docs/design/climb.md); judge output is never approval). Other work can go to Gemini 4 Neon (`antigravity`, `gemini-4-neon`). When Neon quota is exhausted, non-UI work follows the approved fallback ladder (`antigravity`/`gemini-4-neon` -> `antigravity`/`claude-opus-5-5` -> `claudeAgent`/`claude-opus-5-5`, paced at `<= 5` active Neon runs across all hosts) and returns to Neon once quota resets. Follow the skill's routing and approval rules.

### Design skills

For UI design, critique, copy, accessibility, or visual assets, read [docs/agents/design-skills.md](docs/agents/design-skills.md) for skill selection and compatibility with `DESIGN.md`.

### Issue tracker

Issues and specs are tracked in GitHub Issues for `wescodess/budds`. See `docs/agents/issue-tracker.md`.

### Triage labels

The repository uses the default Matt Pocock triage-label vocabulary. See `docs/agents/triage-labels.md`.

### Domain docs

The repository uses a single-context domain-doc layout. See `docs/agents/domain.md`.

### Learn standards and review briefs

- [Neon dev guardrails](docs/agents/neon-dev-guardrails.md) for pre-flight anti-regression checks (`G-01`..`G-08`) and pre-push self-audits on every `gemini-4-neon` development or fix task.
- [Learn standards](docs/agents/learn-standards.md) for implementing or reviewing Learn measurement and the Void. Cite rules by number.
- [Review brief template](docs/agents/review-brief-template.md) for dispatching a review.
