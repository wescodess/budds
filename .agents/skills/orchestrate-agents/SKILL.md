---
name: orchestrate-agents
description: Coordinate multi-agent repository work with one integration owner, bounded assignments, isolated writers and runtime state, independent review, and clean Git delivery. Use when the user asks for subagents, delegation, parallel agent work, or orchestrated research, implementation, or review.
---

# Orchestrate Agents

Own the result end to end. Subagents extend the available context and concurrency;
they do not dilute responsibility for scope, correctness, or delivery.

## Establish the contract

Before dispatching work:

1. Read the governing request, issue, specification, and repository instructions.
2. Record the current branch, base commit, remote target, and dirty worktree. Treat
   unrelated tracked and untracked files as protected user work.
3. State the acceptance boundary and the evidence required to call the task done.
4. Identify shared resources such as ports, dev servers, fixtures, generated files,
   credentials, and backend deployments. Source isolation does not isolate runtime
   state.

For Budds issue operations, read
[the issue-tracker contract](../../../docs/agents/issue-tracker.md). Before delivery,
read [the CI contract](../../../docs/ci.md). Before touching Convex code, read
[`convex/_generated/ai/guidelines.md`](../../../convex/_generated/ai/guidelines.md).

## Keep one integration owner

The primary agent owns scope, task decomposition, integration order, conflict
resolution, final review, the exact-commit verification gate, GitHub delivery, and
the final report. Do not assign two agents responsibility for the same outcome.

Use the smallest useful agent set. Parallelize only work that is independently
bounded. Serialize tightly coupled changes or assignments that would edit the same
files or share mutable runtime state.

If another invoked skill calls for a merger subagent, keep it mechanical: pin the
commits and order, prohibit unrelated edits, inspect the resulting diff, and rerun
the relevant checks. Never integrate two writer branches concurrently.

## Route work and reasoning effort

- **Low effort:** deterministic inventories, link checks, mechanical edits, and
  narrow tests with an explicit expected result.
- **Medium effort:** bounded implementation, test design, codebase exploration,
  and research that requires ordinary judgment.
- **High effort:** subtle specification, standards, security, architecture, or
  correctness reviews where missed interactions would be costly. Use independent
  reviewers so implementer context does not bias the result.
- **Option A — Balanced Codex Diet (`~75%` Codex cut, owner-approved `2026-12-14`):**
  Follow [review-gate](../review-gate/SKILL.md) and the
  [review brief template](../../../docs/agents/review-brief-template.md):
  - **Parallel Neon Pre-Review (`0` Codex tokens):** Immediately after a committed
    push, launch `1×` fresh read-only `antigravity / gemini-4-neon @ high`
    Pre-Review in parallel with hosted CI (pinned to the exact head SHA; cancel
    immediately on any replacement push), supplying one compact
    [SHA-Bound Review Packet](../../../docs/agents/review-brief-template.md#sha-bound-review-packet)
    per head SHA. Fix mechanical defects first. **Codex still strictly waits for
    `20/20` green hosted CI + Neon Pre-Review triage** on the current head SHA.
  - **One Codex model per PR (NEVER run BOTH `Sol` AND `Astra` on the same PR):**
    `0` Codex on docs-only, `ui-design-gate` approval-record (`approved.html` +
    `decision.md`), and pure-test PRs; `1× codex / gpt-6.1-sol @ high` (NEVER
    `max`) on routine UI/frontend/small non-security PRs (SKIP `Astra 6.3`);
    `1× codex / gpt-6.3-astra @ high` on high-risk PRs (backend Convex endpoints,
    auth, `#20` privacy/isolation, schema/migrations, billing, release cutovers;
    SKIP `Sol 6.1`). Reserve `Astra 6.3 @ xhigh/ultra` strictly for milestone-wide
    integrated gates (`#817`).
  - **Ultra-lean fix re-checks & incomplete-coverage guard:** Tiny `<= 15`-line P2
    fixes verify via `1×` fresh read-only `Neon @ high` + new regression test +
    `20/20` green CI (`0` extra Codex tokens). P1 / substantive fixes use a
    diff-only re-check (`git diff <prev_sha> <head_sha>`) on the same single Codex
    model (`medium` for surgical `<= 20`-line patches, `high` for larger P1 fixes,
    `<= 20`-step cap, `0` new `/tmp` probes when proved by the new registered
    regression test + `20/20` CI). If any reviewer hits its step ceiling without
    finishing its checklist, it MUST report `INCOMPLETE COVERAGE at <sha>` and
    NEVER pass by timeout.

Escalate based on ambiguity and risk, not prestige. No public evidence establishes
these tiers as Theo/T3 policy; they are this repository's routing convention.

## Give every agent a bounded packet

Include only what changes the agent's decisions:

- objective and acceptance criteria;
- context pointers to the issue, spec, source files, and governing instructions;
- allowed files or explicit ownership boundaries;
- prohibited actions and external-mutation limits;
- expected validation commands;
- required return contract: findings or changes, files and commits, commands and
  results, remaining risks, and blockers;
- assigned branch/worktree and runtime-state ownership when the agent may write.

Prefer pointers over duplicating long documents. A research agent distinguishes
observed facts, inference, recommendations, and unknowns. A review agent is
read-only and pins its diff or evidence baseline. An implementation agent may edit
only its assigned surface.

## Isolate writers and shared state

Read-only agents may inspect the same checkout. Concurrent writers require separate
branches and worktrees when the execution environment supports them. The primary
agent creates the worktree, supplies its absolute path and branch, and assigns
non-overlapping ownership.

Also assign unique ports, local state directories, fixtures, and backend targets.
Never point a subagent at live or shared state merely because its source tree is
isolated. Do not copy or link credentials into a worktree without explicit
authority and a repository-approved mechanism.

If governing context is untracked, surface that fact. Either give agents an
explicit read-only pointer to the protected source or obtain authority to publish
it; do not silently omit it or copy it into task branches. Reserve dependency and
lockfile ownership for the integration owner, including updates required by
tool-specific guidance such as Convex testing packages.

Subagents may run bounded checks but should not launch independent long-lived dev
servers. After integration, the primary agent owns one coherent browser or client
validation pass when the task needs it.

### `3+2` Slot Cap, Expanded Shared-Resource Integration Lock, and Per-PR State Record

- **`3+2` Active Neon Slot Cap (`<= 5` total):** Cap active `antigravity / gemini-4-neon`
  runs at **`3` builders + `2` reserved pre-review/fix slots (`<= 5` total across
  all hosts)**.
- **Expanded Shared-Resource Integration Lock:** PRs sitting strictly in hosted CI
  do not block a disjoint builder slot **ONLY IF** integration is strictly
  serialized across all shared lock files:
  - `convex/schema.ts`
  - `convex/_generated/api.d.ts`
  - `convex/learnM2DailyLoop.ts`
  - `shared/learn-m2-capabilities.ts`
  - all shared inventory, snapshot, and cost-fixture files (including
    `tests/fixtures/learn-v2-pilot-cost/**`, `server/api/*inventory*.test.ts`,
    `convex/learnV2ArtifactLineage.coverage.test.ts`, and
    `tests/capability-off-parity/**`)
  Never run two writers concurrently that mutate any file in this lock set.
- **Compact Per-PR State Record (for clean post-restart reconciliation):** Maintain
  one compact state record per active PR tracking: PR number & branch, pinned head
  SHA, hosted CI status, parallel Neon Pre-Review thread/status (cancelled on
  replacement push), single Codex review status, shared-lock ownership, and fix
  cycle count (`<= 2`).

## Integrate and review

Require each writer to return a clean, focused commit plus validation evidence.
Inspect the commit and diff before integrating it. Reject scope creep, hidden
generated output, unexplained dependency changes, and claims unsupported by tests
or direct evidence.

Run focused checks throughout implementation. After all changes are integrated:

1. review the complete diff against both repository standards and the originating
   request or spec;
2. fix valid findings and re-review the affected surfaces;
3. run the repository's complete gate against the exact proposed commit;
4. distinguish local, synthetic, preview, hosted-CI, provider, and production proof.

For Budds, compare `docs/ci.md`, `.github/workflows/test.yml`, and the current
package scripts before running the gate. Confirm that aggregate commands cover
every required stage. The current local evidence set includes `pnpm verify`, the
Worker strict environment check, a full-history Gitleaks scan, and `pnpm build`
with the workflow's synthetic configuration. Do not replace this gate with T3
Code's focused-check shortcut while hosted execution is unavailable.

## Deliver clean Git history

- Use one focused integration branch from the repository's correct base (`dev` for
  Budds feature work unless the owning issue says otherwise).
- Stage explicit paths so protected user work cannot enter a commit accidentally.
- Use conventional, plain-language commit and PR titles.
- Keep one concern per PR. If the body needs an unrelated "also," split the work.
- Write the PR body as: the problem in one or two sentences, how it was fixed,
  concise verification evidence, and the model/harness provenance at the end.
- Include before/after images for visible UI changes and a short recording for
  motion or timing changes. Keep PR-only evidence out of the repository.
- Rebase or rewrite history only when integration requires it and authorization
  permits it; do not do ceremonial rewrites.
- Verify bot findings against source, fix real issues, and explain dismissed false
  positives.
- Bind final pre-merge evidence to the tested PR head and record the target base.
  Before merging, confirm the target still matches that validated base. If the base
  moved, integrate it and rerun the full required gate on the new candidate. A
  squash merge creates a new SHA: report the tested head and the resulting remote
  SHA separately rather than claiming the squash commit itself was tested.
- After merge, verify the remote target SHA and resulting tree, then update or
  close the owning issue. Remove task worktrees only after every intended change
  and item of evidence is accounted for; do not rely on commit ancestry after a
  squash merge.

Creating a PR, merging, deploying, changing provider state, or deleting data still
requires authority from the user or the governing repository workflow. A request
to delegate work is not blanket permission for external mutations.

Report only model and harness provenance actually exposed by the environment. Put
PR-only screenshots, recordings, and bulky logs in GitHub uploads, comments, or
the repository's configured artifact store rather than committing them.

## Routinely reclaim workspace space

Reclaim finished orchestration artifacts routinely without risking user or active
work:

- **Cadence:** Reclaim finished delegated task worktrees after every completed
  read-only review round and after every merged PR (after verifying the remote
  target SHA and accounting for every intended change and item of evidence; never
  rely solely on commit ancestry after a squash merge). Also run a hygiene check
  when free disk space drops below 40 GiB or worktree count grows beyond active
  work.
- **Non-destructive five-guard gate:** Remove a delegated task worktree only when
  all five conditions hold:
  1. It is a completed delegated task worktree (never a user checkout, top-level
     thread worktree, or persistent warm read-only review worktree).
  2. It is not attached to any active, queued, or waiting agent thread, nor checked
     out on an open PR branch.
  3. `git status --porcelain` is completely empty (no modified, staged, or
     untracked files).
  4. Its `HEAD` commit is already preserved on the remote (or verified accounted
     for on the merged target) with zero unpushed commits.
  5. Removal uses plain `git worktree remove <path>` (never `--force`), followed by
     `git worktree prune`.
- **Safe temp and cache hygiene (idle-only):** Remove stale parity or e2e temp
  directories older than 60 minutes (never active test runs) and close finished
  test terminals. Run `git gc --auto` or `pnpm store prune` only when zero writer
  or test delegates are running so maintenance cannot race package installation.
- **Never touch:** User worktrees, top-level session worktrees, dirty or unpushed
  worktrees, active delegated worktrees, or persistent warm review checkouts.

## Keep artifacts useful

Use issues or project items for active plans. Keep durable repository documentation
only for cross-cutting decisions, constraints, operations, or user tasks that code
and tests do not explain. Research artifacts follow the owning repository's
convention; do not preserve agent scratch files as permanent documentation.

The evidence behind this adaptation is recorded in
[the Theo/T3 workflow research](../../../docs/research/theo-t3-agent-git-workflow.md).
