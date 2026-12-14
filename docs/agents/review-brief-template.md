# Review brief template

Use for the **Option A — Balanced Codex Diet (`~75%` Codex cut, owner-approved `2026-12-14`)** under the Lean Beta Reset ([review-gate](../../.agents/skills/review-gate/SKILL.md#routing-and-preparation)):

- **Stage 0 — Mandatory Parallel Pre-Review Gate (`0` Codex before `20/20` CI + Neon Pre-Review):** Immediately after a committed push, run **`1×` fast diff-focused fresh read-only `antigravity / gemini-4-neon @ high` Pre-Review** in parallel with hosted CI (pinned to exact head SHA; cancel immediately on replacement push), checking `G-01`..`G-08`, `requireLearnV2*Access`, `users.has*Records`, `.take(N+1)`, withdrawal/evidence links, `#20` isolation, and route/parity inventories. Fix mechanical defects first. **NEVER** dispatch Codex before `20/20` green hosted CI + Neon Pre-Review triage complete on the current head SHA.
- **One Codex Model Per PR (NEVER run BOTH `Sol` AND `Astra` on the same PR):**
  - **High-risk PRs** (backend Convex endpoints, auth, `#20` privacy/isolation, schema/migrations, billing, release cutovers): **SKIP `Sol 6.1`** -> run **`1× codex / gpt-6.3-astra @ high`** ONLY (`<= 55`-step soft ceiling, `<= 1` targeted `/tmp` probe, **NEVER** rerun already-green CI). Reserve `Astra 6.3 @ xhigh/ultra` strictly for milestone-wide integrated gates (`#817`).
  - **Routine UI / frontend / small non-security PRs** (unless touching auth/`#20`): run **`1× codex / gpt-6.1-sol @ high`** (NEVER `max`; `<= 55`-step soft ceiling, `<= 1` targeted `/tmp` probe, **NEVER** rerun already-green CI) with the Daybreak-safe [7-Point Review Protocol](#tuned-sol-61-gpt-61-sol-7-point-astra-63-style-daybreak-safe-review-protocol) and **SKIP `Astra 6.3`**. Fall back immediately to `codex / gpt-6.3-astra @ high` if Daybreak ever triggers.
  - **Docs-only, `ui-design-gate` approval-record (`approved.html` + `decision.md`), and pure-test PRs:** **`0` Codex runs** — verify with **`1×` fresh read-only `antigravity / gemini-4-neon @ high`** + hosted CI (`gitleaks` / `design:capture`).
- **Ultra-Lean Fix Re-Checks:**
  - **Tiny `<= 15`-line P2 fixes:** verify via **`1×` fresh read-only `antigravity / gemini-4-neon @ high` + new regression test + `20/20` green CI** (`0` extra Codex tokens).
  - **P1 / substantive fix re-checks:** diff-only (`git diff <prev_sha> <head_sha>`) on the **SAME single Codex model** used for the PR, at **`medium`** effort for surgical `<= 20`-line patches (`high` for larger P1 fixes), **`<= 20`-step cap**, and **NO new `/tmp` probes** when the new registered regression test + `20/20` green CI already prove the fix.
- **Incomplete-Coverage Rule (NEVER pass by timeout):** If a reviewer reaches its step ceiling or budget (`<= 55` steps full / `<= 20` steps re-check) without finishing its checklist, it **MUST report `INCOMPLETE COVERAGE at <sha>`** listing what remained unchecked and **NEVER** emit `CLEAN`.

Replace the angle-bracket fields before dispatch. Describe product behaviour plainly in neutral product-correctness terms, including the action, state, or result the reviewer must verify.

## Setup

- PR and ticket or spec: `<PR URL>` and `<ticket or spec>`
- Fetch `<PR head ref>` from `<remote>` and verify it resolves to `<head SHA>`. Review that SHA. Report any mismatch before reviewing.
- Use `<base SHA>` as the diff base. Read `git diff <base SHA> <head SHA>` (or `git diff <prev SHA> <head SHA>` for diff-only fix re-checks).
- Review scope: `<Stage 0 Pre-Review: 1x Neon @ high | Routine UI/non-security: 1x Sol 6.1 @ high (Astra SKIPPED) | High-risk: 1x Astra 6.3 @ high (Sol SKIPPED) | Diff-only fix re-check: same single Codex model @ medium|high (<= 20 steps, 0 new probes if proved by regression test + 20/20 CI) | Milestone integrated gate #817: Astra 6.3 @ xhigh|ultra>`.
- Step & probe budget: `<Full review: <= 55-step soft ceiling, <= 1 targeted /tmp probe, NEVER rerun green CI | Diff-only fix re-check: <= 20-step cap, 0 new /tmp probes when proved by regression test + 20/20 CI>`.
- Dismissed findings and reasons: `<ledger link or none>`.

<a id="sha-bound-review-packet"></a>
## SHA-Bound Review Packet (1 compact packet per head SHA — mandatory)

Attach one compact packet per pinned head SHA so reviewers verify immediately instead of burning 15–25 steps mapping the diff:

```markdown
### SHA-Bound Review Packet (`<head SHA>`)
- **Base / Head SHA:** `<base SHA>` -> `<head SHA>` (hosted CI: `<20/20 green | running in parallel for Stage 0 Neon Pre-Review>`)
- **Diffstat:** `<output of git diff --stat base..head, summarized to changed files & +/- counts>`
- **Changed symbols:** `<functions, components, Convex tables/indexes, validators, schemas touched>`
- **Direct callers (1-hop):** `<sibling callers, projections, UI composables, export/deletion/retirement hooks>`
- **Registered endpoints:** `<Convex queries/mutations/actions, Nitro server/api/** routes, HTTP actions>`
- **Affected guardrails:** `<applicable G-01..G-08 IDs + one-line self-audit status>`
- **Proof commands:** `<targeted Vitest, pnpm typecheck:convex, ESLint, parity/inventory commands + exit status>`
- **Mutation evidence:** `<brief mutation/revert proof confirming new guard/fix fails when reverted>`
- **Unresolved decisions:** `<open spec questions, owner decisions, or none>`
```

## Read

- `<ticket or spec, changed files, and affected entry points>`
- `<applicable design decision records, standards, and boundary/contract model>`
- [Review gate](../../.agents/skills/review-gate/SKILL.md), [Neon dev guardrails](neon-dev-guardrails.md) (verify the author's `G-01`..`G-08` self-audit claims against the diff), and, for Learn, the [numbered Learn standards](learn-standards.md).

## Review bar and signal triage (Lean Beta Reset)

- Review for `<dark-merge or full>` bar. Activation issue: `<issue URL if the owner designated one, e.g. #642>`.
- **4 Real Beta Safety Invariants (`#642` Trim — ONLY block merges to `dev` on these 4 invariants):**
  1. **No cross-user or Learn Standard `#20` leaks** — no answer keys, rubrics, grading criteria, or other learners' data exposed regardless of flag state.
  2. **`$25/mo` Exa reservation ceiling & canonical rights-withdrawal fail-closed** — no runaway spend, no serving withdrawn/suppressed sources.
  3. **Green CI (`20/20`) & additive-only schema** — no broken builds, no destructive index/table changes.
  4. **Feature works end-to-end** — real registered entrypoints wired cleanly, no runtime/UI crashes.
- **Hard ban on Scope Hydra:** Do **NOT** raise or spawn blocking `#642` sub-tickets for theoretical multi-fault chains (interrupted 1-row migrations across 73+ owners, single-flag mid-migration rollbacks, legacy byte-trim differences). Do not churn on P3 nits, JSDoc/comment tweaks, style preferences, or hypothetical multi-fault races.
- **Tier 1 (Blocking — hard cap: 2 fix cycles per PR):**
  - Only confirmed `P0`/`P1` ship-stoppers and material `P2` defects that breach one of the 4 Real Beta Safety Invariants block merge to `dev` (see [Bar for merging to `dev`](../../.agents/skills/review-gate/SKILL.md#bar-for-merging-to-dev)).
  - Under `#642` dark-merge, mark a confirmed Tier 1 finding **merge-blocking** if it breaches any of the 4 Real Beta Safety Invariants, or **activation-blocking** only if it is a concrete, material enabled-behaviour defect gated behind default-off flags (never a theoretical Scope Hydra chain or `P2-low`/`P3` item).
- **Tier 2 (Non-blocking — `#843` `Post-Beta Hardening`):**
  - Genuine low-impact **`P2-low` / `P3`** defects do not block merge (full or dark-merge), do not fail narrow delta checks, do not trigger extra mid-PR fix rounds, and are **never** attached as blocking `#642` sub-tickets. List them in the `#843` (`Post-Beta Hardening`) return section so the orchestrator can group them as non-blocking bullets on `#843`.
- Cite the written rule for each finding, including its number for Learn. Send any proposed new rule as a spec question.
- Severity scale: **P0** (critical), **P1** (high), **P2** (material medium vs `P2-low`), **P3** (low).

<a id="tuned-sol-62-gpt-62-sol-5-tweak-daybreak-safe-review-protocol"></a>
<a id="tuned-sol-61-gpt-61-sol-6-point-astra-63-style-daybreak-safe-review-protocol"></a>
## Tuned Sol 6.1 (`gpt-6.1-sol`) 7-Point Astra-6.3-Style Daybreak-Safe Review Protocol

Include all seven requirements below whenever dispatching **`codex / gpt-6.1-sol @ high`** (routine UI / frontend / non-security PRs ONLY; NEVER `max`; SKIP `Astra 6.3`), and apply the same technical verification discipline on high-risk **`codex / gpt-6.3-astra @ high`** reviews (SKIP `Sol 6.1`; NEVER run BOTH on the same PR). Respect the **`<= 55`-step soft ceiling** (`<= 20`-step cap on diff-only fix re-checks), **NEVER** rerun already-green CI, and if the step ceiling / budget is reached before completing the checklist, **report `INCOMPLETE COVERAGE at <sha>`** (listing what remained unchecked) and **NEVER** emit `CLEAN` by timeout. If a Daybreak filter abort ever occurs on `gpt-6.1-sol`, do **not** retry `gpt-6.1-sol` — fall back immediately to `codex / gpt-6.3-astra @ high` and record the fallback in the review ledger.

1. **Zero-Edit `/tmp` Vite-Plugin Runtime Probe Recipe (at most `1` targeted probe; `0` new probes on fix re-checks proved by a new registered regression test + `20/20` CI; explicit `N/A` if docs/policy-only):**
   Never edit tracked repository files to run runtime or mutation probes. Create a unique temp directory per concurrent reviewer (`/tmp/probe-<slot>`, e.g., `/tmp/probe-sa1`), verify `git status --porcelain` is empty at start and end, and remove `/tmp/probe-<slot>` before returning:

   ```js
   // /tmp/probe-<slot>/probe.config.mjs
   import base from '<REPO_ROOT>/vitest.config.ts'
   export default {
     ...base,
     root: process.cwd(),
     plugins: [...(base.plugins ?? []), {
       name: 'probe-inject',
       enforce: 'pre',
       transform(code, id) {
         if (!id.endsWith('<TARGET_REL_PATH>')) return null
         const next = code.replace('<BEFORE>', '<AFTER>')
         if (next === code) throw new Error('probe-inject: target pattern not matched')
         return { code: next, map: null }
       },
     }],
   }
   ```

   Run the targeted probe with:

   ```bash
   node_modules/.bin/vitest run --config /tmp/probe-<slot>/probe.config.mjs --no-cache --no-file-parallelism --maxWorkers=1 -t '<TAG>'
   ```

   Remove `/tmp/probe-<slot>` (`rm -rf /tmp/probe-<slot>`) and confirm `git status --porcelain` is empty before exit.

2. **Targeted Paired `(control, variant)` Differential Probe (`<= 1` probe on full review; `0` new probes on fix re-checks when proved by a new registered regression test + `20/20` CI; explicit `N/A` if docs/policy-only):**
   Use the [SHA-Bound Review Packet](#sha-bound-review-packet) to focus directly on the highest-risk boundary and run **at most `1` targeted paired `(control, variant)` runtime probe** (comparing an unmodified `(control)` run against an injected `(variant)` run) targeting boundary equality (`===`), `0 / 1 / 2+` cardinality, real registered entrypoints, Vue optional `boolean` prop coercion, Convex validator/schema parity, or capability-off behaviour where touched. Never rerun already-green full CI suites.

3. **Output-Surface Field-Origin Audit:**
   Enumerate every field serialized to learner/client projections or persisted records touched by the diff and classify each field's origin as **`server-issued`**, **`provider-returned`**, or **`cached-snapshot`** (mark `N/A` with reason if no serialized/persisted fields are touched). Flag any contract divergence or unintended field visibility where provider-returned or stale cached-snapshot data crosses an authoritative boundary or learner projection, including secondary text fields (Mermaid source/descriptions, revision checkpoints, summary fields, and combined payload concatenations).

4. **1-Hop Blast-Radius Grep + Built-Artifact Check:**
   Grep repo-wide for sibling callers, projections, `convex/dataExport.ts`, `convex/accountDeletion.ts`, `convex/learnV2PilotRetirement.ts`, `convex/learnV2Retention.ts`, and (when touching Learn parity/lineage or Nitro routes) `tests/fixtures/learn-v2-pilot-cost/ordinary-mounted-routes.json`, `tests/fixtures/learn-v2-pilot-cost/dev-640baa23-mounted.json`, `server/api/stored-work-off-parity-inventory.test.ts`, `tests/fixtures/learn-v2-pilot-cost/dev-*.json`, `convex/learnV2ArtifactLineage.coverage.test.ts`, and `tests/capability-off-parity/sentinels.test.ts` (mark `N/A` explicitly if docs/policy-only or non-Learn), plus `dist/_nuxt/` and SSR `<link rel="prefetch">` output whenever UI or routes are touched. Verify every new validator, guard, route, or policy is wired into its real production, CI, or agent entrypoint (not fixture-only).

5. **Cross-Layer Payload & Branch-Precedence Probe (explicit `N/A` if docs/policy-only):**
   Verify every client-to-server payload, ID, and format touched by the diff against the real shared server validators and regexes (confirming zero contract divergence between UI/composables and server handlers), AND trace multi-branch state precedence (such as reopen, resume, pending access, and fallback ordering) to confirm higher-precedence branches cannot be shadowed or out-of-order.

6. **Strict Neutral Product-Correctness Vocabulary (Daybreak-Safe):**
   Frame both the review brief and every finding strictly in neutral product-correctness terms: use **`invariant mismatch`**, **`unexpected fallback`**, **`unintended field visibility`**, **`boundary check`**, **`contract divergence`**, and **`state transition defect`** — never `bypass`, `exploit`, `adversarial`, `attack`, `malicious`, or `spoof` (which trigger false-positive Daybreak filter aborts). If Daybreak ever triggers anyway, do not retry `gpt-6.1-sol` — fall back immediately to `codex / gpt-6.3-astra @ high`.

7. **Mandatory Anti-Short-Circuit Checklist & Incomplete-Coverage Guard:**
   Before emitting `CLEAN`, `NOT CLEAN`, or `INCOMPLETE COVERAGE`, output an explicit **`PASS` / `DEFECT` / `N/A` / `UNCHECKED`** line with concrete evidence (command, file/line, or grep result) for **each of the 4 Lean Beta Safety Invariants** and **each of the 7 protocol steps**. Never emit a bare verdict without completing every row, and **NEVER** emit `CLEAN` if any applicable row is `UNCHECKED` or the step ceiling / budget was reached (emit `INCOMPLETE COVERAGE at <sha>` listing everything unchecked).

### Copy-paste addendum for Option A single-model Codex briefs (`Sol 6.1 @ high` routine OR `Astra 6.3 @ high` high-risk)

```markdown
## Option A single-model 7-point execution protocol (mandatory; <= 55-step soft ceiling / <= 20-step fix re-check)
1. **Zero-edit `/tmp` Vite-plugin runtime probe (<= 1 targeted probe; 0 new probes on fix re-checks proved by regression test + 20/20 CI; explicit `N/A` if docs/policy-only):** Put throwaway probe config in a unique `/tmp/probe-<slot>/probe.config.mjs` (Vite `transform` plugin wrapping `<REPO_ROOT>/vitest.config.ts`) and run `node_modules/.bin/vitest run --config /tmp/probe-<slot>/probe.config.mjs --no-cache --no-file-parallelism --maxWorkers=1 -t '<TAG>'`. Never edit repo files; never rerun already-green CI; remove `/tmp/probe-<slot>` before exit and confirm `git status --porcelain` is empty at start and end.
2. **Targeted paired `(control, variant)` differential probe (<= 1 probe full / 0 on proved fix re-checks; explicit `N/A` if docs/policy-only):** Start from the SHA-Bound Review Packet and run at most `1` paired positive/negative runtime probe comparing unmodified `(control)` vs injected `(variant)` across real registered entrypoints and boundary transitions.
3. **Output-surface field-origin audit:** Enumerate every serialized learner/client projection field and persisted record field touched by the diff (including secondary text fields such as Mermaid source/descriptions, revision checkpoints, summary fields, and combined concatenations) and classify each as `server-issued` vs `provider-returned` vs `cached-snapshot` (explicit `N/A` if none touched).
4. **1-hop blast-radius grep + built-artifact check:** Grep sibling callers, projections, `convex/dataExport.ts`, `convex/accountDeletion.ts`, `convex/learnV2PilotRetirement.ts`, `convex/learnV2Retention.ts`, Nitro route parity inventories (`ordinary-mounted-routes.json`, `dev-640baa23-mounted.json`, `stored-work-off-parity-inventory.test.ts`), verify real entrypoint wiring, and check `dist/_nuxt/` and SSR `<link rel="prefetch">` if UI or routes are touched (mark `N/A` if unaffected).
5. **Cross-layer payload & branch-precedence probe (explicit `N/A` if docs/policy-only):** Verify every client-to-server payload, ID, and format against the real shared server validators/regexes AND trace multi-branch state precedence (e.g. reopen, resume, fallback ordering).
6. **Strict neutral product-correctness vocabulary (Daybreak-safe):** State all findings in neutral product-correctness terms (`invariant mismatch`, `unexpected fallback`, `unintended field visibility`, `boundary check`, `contract divergence`, `state transition defect`). If Daybreak triggers on `gpt-6.1-sol`, abort and fall back immediately to `codex / gpt-6.3-astra @ high`.
7. **Mandatory anti-short-circuit checklist + incomplete-coverage guard:** Emit an explicit `PASS` / `DEFECT` / `N/A` / `UNCHECKED` line with concrete evidence for each of the 4 Lean Beta Safety Invariants and all 7 protocol steps before emitting a verdict. If you hit your step ceiling/budget without finishing every item, emit `INCOMPLETE COVERAGE at <sha>` listing what remained unchecked — NEVER pass by timeout.

### Convex / Learn V2 sub-checklist (Stage 0 Neon Pre-Review + High-risk `1× Astra 6.3 @ high`; mark `N/A` if non-Convex)
- **Learn V2 access gates:** Confirm every new or modified Learn V2 Convex query/mutation enforces `requireLearnV2QueryAccess` / `requireLearnV2MutationAccess` strictly after the off-mode gate (except explicit owner-only export/deletion rollback exemptions in `docs/qa/learn-v2-access-gates.md`).
- **Pre-bootstrap atomic owner marker stamping:** Confirm every mutation writing to a marker-gated personal table fails closed (`LearnAccessError`) when the owner `users` row is absent and atomically stamps `users.has*Records = true` so `convex/accountDeletion.ts` and owner ZIP `convex/dataExport.ts` include pre-bootstrap rows.
- **Bounded-scan `.take(N + 1)` overflow-sentinel caps & live canonical withdrawal:** Confirm every evidence/withdrawal/mapping/lineage query uses bounded `.take(N + 1)` with explicit fail-closed overflow handling and `forceCanonicalCheck: true` regardless of capability flags, index-filters out historical/completed/irrelevant rows to prevent cap crowding or false `truncated` states, never triggers an unexpected v1/default fallback without an exact indexed lookup confirming no excluded/revoked v2 row sits beyond row `N`, and enforces live canonical withdrawal across both legacy `sourceSnapshotIdsJson` and bounded owner-scoped `learnResponseEvidenceLinks` for every qualifying `submissionId` regardless of capability flags.
- **Secondary text fields `#20` guard & Nitro route parity:** Confirm server-stored rubric/held-out-prompt checks cover ALL learner-visible text fields (including Mermaid source/descriptions, revision checkpoints, summary fields, combined payload concatenation, and CJK / symbol-only prompts), and confirm every new `server/api/**` route registers in `ordinary-mounted-routes.json`, `dev-640baa23-mounted.json`, and `stored-work-off-parity-inventory.test.ts` with default-off and enabled parity.
```

## Checks

Do **NOT** rerun already-green hosted CI (`20/20` full suite / lint / typecheck). Start from the [SHA-Bound Review Packet](#sha-bound-review-packet) and run at most `1` targeted `/tmp` probe (`0` new probes on fix re-checks when the new registered regression test + `20/20` green CI already prove the fix) plus the applicable 7-point checks (explicitly noting `N/A` on docs/policy-only or non-UI/non-Learn PRs). Report which checks ran and which were unrun, `N/A`, or `UNCHECKED`. Confirm `git status --porcelain` is empty before returning. Stop only processes you started, by PID; pattern-based kills are prohibited.

## Return

Complete the **Anti-Short-Circuit Checklist** first, then emit the verdict required by [review mechanics](../../.agents/skills/review-gate/SKILL.md#review-mechanics-for-all-work) (`CLEAN FOR <dark-merge|full> BAR at <sha>`, `NOT CLEAN at <sha>`, or `INCOMPLETE COVERAGE at <sha>` if step ceiling/budget was reached before completing all items — never pass by timeout).

### Anti-Short-Circuit Checklist (mandatory before verdict)

```text
Invariant 1 (No cross-user or Learn Standard #20 leaks): <PASS | DEFECT | N/A | UNCHECKED> — <concrete evidence>
Invariant 2 ($25/mo Exa ceiling & canonical rights-withdrawal fail-closed): <PASS | DEFECT | N/A | UNCHECKED> — <concrete evidence>
Invariant 3 (Green CI 20/20 & additive-only schema): <PASS | DEFECT | N/A | UNCHECKED> — <concrete evidence>
Invariant 4 (Feature works end-to-end, real entrypoints wired, no crashes): <PASS | DEFECT | N/A | UNCHECKED> — <concrete evidence>
Protocol 1 (Zero-edit /tmp Vite-plugin probe recipe, <= 1 probe): <PASS | DEFECT | N/A | UNCHECKED> — <concrete evidence>
Protocol 2 (Targeted paired control/variant differential probe): <PASS | DEFECT | N/A | UNCHECKED> — <concrete evidence>
Protocol 3 (Output-surface field-origin audit incl. secondary fields): <PASS | DEFECT | N/A | UNCHECKED> — <concrete evidence>
Protocol 4 (1-hop blast-radius grep + Nitro/built-artifact check): <PASS | DEFECT | N/A | UNCHECKED> — <concrete evidence>
Protocol 5 (Cross-layer payload & branch-precedence probe): <PASS | DEFECT | N/A | UNCHECKED> — <concrete evidence>
Protocol 6 (Neutral product-correctness vocabulary): <PASS | DEFECT | N/A | UNCHECKED> — <concrete evidence>
Protocol 7 (Checklist completed prior to verdict; incomplete coverage reported if budget hit): <PASS | DEFECT | UNCHECKED> — <concrete evidence>
```

### Verdict

```text
<CLEAN FOR dark-merge BAR at <sha> | CLEAN FOR full BAR at <sha> | NOT CLEAN at <sha> | INCOMPLETE COVERAGE at <sha>>
```

If emitting `INCOMPLETE COVERAGE at <sha>`, explicitly list every unchecked file, invariant, and protocol item directly beneath the verdict so the orchestrator can complete coverage without blind spots.

### Blocking findings (`P0`, `P1`, material `P2` breaching the 4 invariants)

Report each confirmed blocking defect using this format:

```text
<P0/P1/P2> | <file:line> | <merge-blocking or activation-blocking, if applicable>
Repro: <concrete steps or input and observed behaviour>
Expected: <required behaviour>
Rule broken: <invariant 1-4, document and section, or Learn rule number>
Evidence and confidence: <observations and confidence>
Suggested fix: <smallest change that restores the required behaviour>
```

### `#843` (`Post-Beta Hardening`) non-blocking bullets (optional, genuine low-impact `P2-low` / `P3` only)

List genuine, low-impact defects as non-blocking bullets for `#843` (`Post-Beta Hardening`) without stalling this PR or spawning blocking `#642` sub-tickets. Omit style preferences, JSDoc/comment tweaks, P3 nits, and theoretical multi-fault Scope Hydra chains.

```text
- [<P2-low/P3>] <domain/surface> (<file:line>): <brief concrete trigger and observed impact>
```

Follow with targeted check and probe results, unrun/`N/A` checks, and any spec questions.
