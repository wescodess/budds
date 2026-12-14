# Review brief template

Use for the Lean Beta Reset review workflow ([review-gate](../../.agents/skills/review-gate/SKILL.md#routing-and-preparation)):

- **Stage A (Every PR):** **`1×` (NOT `2×` parallel) `codex / gpt-6.1-sol`** at **`reasoningEffort: "max"`** for full code/runtime reviews and **`reasoningEffort: "high"`** for docs-only PRs (NEVER `"ultra"` on routine PRs) with the mandatory [7-Point Astra-6.3-Style Daybreak-Safe Review Protocol](#tuned-sol-61-gpt-61-sol-7-point-astra-63-style-daybreak-safe-review-protocol) below. Fall back immediately to `codex / gpt-6.3-astra @ high` if Daybreak ever triggers.
- **Narrow delta check:** **`1×` focused `codex / gpt-6.1-sol` @ `reasoningEffort: "high"`** (with the 7-point protocol) only when a follow-up fix (`<= 30` non-test lines) changes runtime logic; test-only and docs-only follow-ups verify via targeted tests + CI (`20/20`) without resetting clean reviews.
- **Stage B (High-risk gates ONLY):** **SKIP Stage B completely** on ordinary feature, UI, bugfix, and docs PRs once `1× Tuned gpt-6.1-sol` (`"max"` full code/runtime, `"high"` docs-only) + CI (`20/20`) are green. Run **`1× codex / gpt-6.3-astra` @ `high`** (`"xhigh"` only for schema or auth) **ONLY** on high-risk **auth, security/privacy isolation (`#20`), schema, or release-gate** PRs. Reserve **`"ultra"`** strictly for the final integrated pre-release **`#817`** audit — **NEVER** on routine per-PR reviews.

Replace the angle-bracket fields before dispatch. Describe product behaviour plainly in neutral product-correctness terms, including the action, state, or result the reviewer must verify.

## Setup

- PR and ticket or spec: `<PR URL>` and `<ticket or spec>`
- Fetch `<PR head ref>` from `<remote>` and verify it resolves to `<head SHA>`. Review that SHA. Report any mismatch before reviewing.
- Use `<base SHA>` as the diff base. Read `git diff <base SHA> <head SHA>`.
- Review scope: `<Stage A: 1x Tuned Sol 6.1 @ max (or high for docs-only) | Narrow delta check: 1x Tuned Sol 6.1 @ high | High-risk Stage B: 1x Astra 6.3 @ high (or xhigh for schema/auth) | Pre-release #817 audit: Astra 6.3 @ ultra>`.
- Dismissed findings and reasons: `<ledger link or none>`.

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

Include all seven requirements below whenever dispatching `codex / gpt-6.1-sol` (`"max"` for full code/runtime Stage A, `"high"` for narrow delta checks and docs-only PRs), and apply the same technical verification discipline on high-risk `codex / gpt-6.3-astra` Stage B runs. If a Daybreak filter abort ever occurs on `gpt-6.1-sol`, do **not** retry `gpt-6.1-sol` — fall back immediately to `codex / gpt-6.3-astra @ high` and record the fallback in the review ledger.

1. **Zero-Edit `/tmp` Vite-Plugin Runtime Probe Recipe (skip with explicit `N/A` note if docs/policy-only):**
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

   Run each targeted probe with:

   ```bash
   node_modules/.bin/vitest run --config /tmp/probe-<slot>/probe.config.mjs --no-cache --no-file-parallelism --maxWorkers=1 -t '<TAG>'
   ```

   Remove `/tmp/probe-<slot>` (`rm -rf /tmp/probe-<slot>`) and confirm `git status --porcelain` is empty before exit.

2. **Paired `(control, variant)` Differential Probing (`>= 2` targeted probes; explicit `N/A` if docs/policy-only):**
   Run `>= 2` paired positive/negative runtime probes — comparing an unmodified `(control)` run against each injected `(variant)` run — targeting boundary equality (`===`), `0 / 1 / 2+` cardinality, real registered entrypoints, Vue optional `boolean` prop coercion, Convex validator/schema parity, or capability-off behaviour where touched.

3. **Output-Surface Field-Origin Audit:**
   Enumerate every field serialized to learner/client projections or persisted records touched by the diff and classify each field's origin as **`server-issued`**, **`provider-returned`**, or **`cached-snapshot`** (mark `N/A` with reason if no serialized/persisted fields are touched). Flag any contract divergence or unintended field visibility where provider-returned or stale cached-snapshot data crosses an authoritative boundary or learner projection.

4. **1-Hop Blast-Radius Grep + Built-Artifact Check:**
   Grep repo-wide for sibling callers, projections, `convex/dataExport.ts`, `convex/accountDeletion.ts`, `convex/learnV2PilotRetirement.ts`, `convex/learnV2Retention.ts`, and (when touching Learn parity/lineage) `tests/fixtures/learn-v2-pilot-cost/dev-*.json`, `convex/learnV2ArtifactLineage.coverage.test.ts`, and `tests/capability-off-parity/sentinels.test.ts` (mark `N/A` explicitly if docs/policy-only or non-Learn), plus `dist/_nuxt/` and SSR `<link rel="prefetch">` output whenever UI or routes are touched. Verify every new validator, guard, route, or policy is wired into its real production, CI, or agent entrypoint (not fixture-only).

5. **Cross-Layer Payload & Branch-Precedence Probe (explicit `N/A` if docs/policy-only):**
   Verify every client-to-server payload, ID, and format touched by the diff against the real shared server validators and regexes (confirming zero contract divergence between UI/composables and server handlers), AND trace multi-branch state precedence (such as reopen, resume, pending access, and fallback ordering) to confirm higher-precedence branches cannot be shadowed or out-of-order.

6. **Strict Neutral Product-Correctness Vocabulary (Daybreak-Safe):**
   Frame both the review brief and every finding strictly in neutral product-correctness terms: use **`invariant mismatch`**, **`unexpected fallback`**, **`unintended field visibility`**, **`boundary check`**, **`contract divergence`**, and **`state transition defect`** — never `bypass`, `exploit`, `adversarial`, `attack`, `malicious`, or `spoof` (which trigger false-positive Daybreak filter aborts). If Daybreak ever triggers anyway, do not retry `gpt-6.1-sol` — fall back immediately to `codex / gpt-6.3-astra @ high`.

7. **Mandatory Anti-Short-Circuit Checklist Output:**
   Before emitting `CLEAN` or `NOT CLEAN`, output an explicit **`PASS` / `DEFECT` / `N/A`** line with concrete evidence (command, file/line, or grep result) for **each of the 4 Lean Beta Safety Invariants** and **each of the 7 protocol steps**. Never emit a bare verdict without completing every row.

### Copy-paste addendum for Tuned Sol 6.1 (`gpt-6.1-sol`) briefs

```markdown
## Tuned Sol 6.1 (gpt-6.1-sol @ max full / high delta & docs) 7-point execution protocol (mandatory)
1. **Zero-edit `/tmp` Vite-plugin runtime probes (explicit `N/A` if docs/policy-only):** Put throwaway probe configs in a unique `/tmp/probe-<slot>/probe.config.mjs` (Vite `transform` plugin wrapping `<REPO_ROOT>/vitest.config.ts`) and run `node_modules/.bin/vitest run --config /tmp/probe-<slot>/probe.config.mjs --no-cache --no-file-parallelism --maxWorkers=1 -t '<TAG>'`. Never edit repo files; remove `/tmp/probe-<slot>` before exit and confirm `git status --porcelain` is empty at start and end.
2. **Paired `(control, variant)` differential probing (`>= 2` targeted probes; explicit `N/A` if docs/policy-only):** Run `>= 2` paired positive/negative runtime probes comparing unmodified `(control)` vs injected `(variant)` runs across real registered entrypoints and boundary transitions.
3. **Output-surface field-origin audit:** Enumerate every serialized learner/client projection field and persisted record field touched by the diff and classify each as `server-issued` vs `provider-returned` vs `cached-snapshot` (explicit `N/A` if none touched).
4. **1-hop blast-radius grep + built-artifact check:** Grep sibling callers, projections, `convex/dataExport.ts`, `convex/accountDeletion.ts`, `convex/learnV2PilotRetirement.ts`, `convex/learnV2Retention.ts` (mark `N/A` if docs/policy-only or non-Learn), verify real entrypoint wiring, and check `dist/_nuxt/` and SSR `<link rel="prefetch">` if UI or routes are touched.
5. **Cross-layer payload & branch-precedence probe (explicit `N/A` if docs/policy-only):** Verify every client-to-server payload, ID, and format against the real shared server validators/regexes AND trace multi-branch state precedence (e.g. reopen, resume, fallback ordering).
6. **Strict neutral product-correctness vocabulary (Daybreak-safe):** State all findings in neutral product-correctness terms (`invariant mismatch`, `unexpected fallback`, `unintended field visibility`, `boundary check`, `contract divergence`, `state transition defect`). If Daybreak triggers, abort and fall back immediately to `codex / gpt-6.3-astra @ high`.
7. **Mandatory anti-short-circuit checklist output:** Emit an explicit `PASS` / `DEFECT` / `N/A` line with concrete evidence for each of the 4 Lean Beta Safety Invariants and all 7 protocol steps before emitting `CLEAN` or `NOT CLEAN`.

### Convex / Learn V2 sub-checklist (Stage A `1× Tuned Sol 6.1 @ max`; mark `N/A` if non-Convex)
- **Learn V2 access gates:** Confirm every new or modified Learn V2 Convex query/mutation enforces `requireLearnV2QueryAccess` / `requireLearnV2MutationAccess` strictly after the off-mode gate (except explicit owner-only export/deletion rollback exemptions in `docs/qa/learn-v2-access-gates.md`).
- **Pre-bootstrap atomic owner marker stamping:** Confirm every mutation writing to a marker-gated personal table fails closed (`LearnAccessError`) when the owner `users` row is absent and atomically stamps `users.has*Records = true` so `convex/accountDeletion.ts` and owner ZIP `convex/dataExport.ts` include pre-bootstrap rows.
- **Bounded-scan `.take(N)` caps & live canonical withdrawal:** Confirm `.take(N)` scans index-filter out historical/completed/irrelevant rows to prevent cap crowding or false `truncated` states, never trigger an unexpected v1/default fallback without an exact indexed lookup confirming no excluded/revoked v2 row sits beyond row `N`, and enforce live canonical withdrawal across both legacy `sourceSnapshotIdsJson` and bounded owner-scoped `learnResponseEvidenceLinks` for every qualifying `submissionId` regardless of capability flags.
```

## Checks

Run only `<targeted tests and probes>` plus the applicable 7-point runtime, cross-layer payload/branch-precedence, 1-hop blast-radius, and built-artifact checks (explicitly noting `N/A` on docs/policy-only or non-UI/non-Learn PRs). CI runs the full `20/20` suite. Report which checks ran and which were unrun or `N/A`. Confirm `git status --porcelain` is empty before returning. Stop only processes you started, by PID; pattern-based kills are prohibited.

## Return

Complete the **Anti-Short-Circuit Checklist** first, then emit the verdict required by [review mechanics](../../.agents/skills/review-gate/SKILL.md#review-mechanics-for-all-work) (`CLEAN FOR <dark-merge|full> BAR at <sha>` or `NOT CLEAN at <sha>`).

### Anti-Short-Circuit Checklist (mandatory before verdict)

```text
Invariant 1 (No cross-user or Learn Standard #20 leaks): <PASS | DEFECT | N/A> — <concrete evidence>
Invariant 2 ($25/mo Exa ceiling & canonical rights-withdrawal fail-closed): <PASS | DEFECT | N/A> — <concrete evidence>
Invariant 3 (Green CI 20/20 & additive-only schema): <PASS | DEFECT | N/A> — <concrete evidence>
Invariant 4 (Feature works end-to-end, real entrypoints wired, no crashes): <PASS | DEFECT | N/A> — <concrete evidence>
Protocol 1 (Zero-edit /tmp Vite-plugin probe recipe): <PASS | DEFECT | N/A> — <concrete evidence>
Protocol 2 (Paired control/variant differential probes >= 2): <PASS | DEFECT | N/A> — <concrete evidence>
Protocol 3 (Output-surface field-origin audit): <PASS | DEFECT | N/A> — <concrete evidence>
Protocol 4 (1-hop blast-radius grep + built-artifact check): <PASS | DEFECT | N/A> — <concrete evidence>
Protocol 5 (Cross-layer payload & branch-precedence probe): <PASS | DEFECT | N/A> — <concrete evidence>
Protocol 6 (Neutral product-correctness vocabulary): <PASS | DEFECT | N/A> — <concrete evidence>
Protocol 7 (Checklist completed prior to verdict): <PASS | DEFECT> — <concrete evidence>
```

### Verdict

```text
<CLEAN FOR dark-merge BAR at <sha> | CLEAN FOR full BAR at <sha> | NOT CLEAN at <sha>>
```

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
