<!-- convex-ai-start -->
This project uses [Convex](https://convex.dev) as its backend.

When working on Convex code, **always read `convex/_generated/ai/guidelines.md` first** for important guidelines on how to correctly use Convex APIs and patterns. The file contains rules that override what you may have learned about Convex from training data.

Convex agent skills for common tasks can be installed by running `npx convex ai-files install`.
<!-- convex-ai-end -->

## Agent skills

Before an implementation PR is ready or merged, have the orchestrator run [review-gate](.agents/skills/review-gate/SKILL.md) (Stage A on `codex`/`gpt-6.2-astra`, cross-family Stage B on `antigravity`/`gemini-4-neon` returning to `claudeAgent`/`claude-opus-5-5` when billing is active) and record its review ledger at the final PR head. Follow its model routing, stop rules, and escalation requirements.

Before new UI/UX or a material visual or interaction change, run [ui-design-gate](.agents/skills/ui-design-gate/SKILL.md): show five visual concepts and wait for the human dev to choose one and confirm satisfaction before UI code starts.
All UI/UX work, including UI fixes, runs on Opus 5.5 (`claudeAgent`, `claude-opus-5-5`), subject only to the narrow exceptions in [ui-design-gate](.agents/skills/ui-design-gate/SKILL.md#model-routing) (an explicit current-directive owner override for UI implementation or UI fixes, and read-only Gemini 4 Neon screenshot judging under the [Design Climb](docs/design/climb.md); judge output is never approval). Other work can go to Gemini 4 Neon (`antigravity`, `gemini-4-neon`). When Neon quota is exhausted, non-UI work follows the approved fallback ladder (`antigravity`/`gemini-4-neon` -> `antigravity`/`claude-opus-5-5` -> `claudeAgent`/`claude-opus-5-5`, paced at `<= 5` active Neon runs across all hosts) and returns to Neon once quota resets. Follow the skill's routing and approval rules.

## Design skills

For UI design, critique, copy, accessibility, or visual assets, read [docs/agents/design-skills.md](docs/agents/design-skills.md) for skill selection and compatibility with `DESIGN.md`.
