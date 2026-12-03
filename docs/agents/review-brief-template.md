# Stage A review brief template

Replace the angle-bracket fields before dispatch. Describe product behaviour plainly, including the action, state or result the reviewer should verify.

## Setup

- PR and ticket or spec: `<PR URL>` and `<ticket or spec>`
- Fetch `<PR head ref>` from `<remote>` and verify it resolves to `<head SHA>`. Review that SHA. Report any mismatch before reviewing.
- Use `<base SHA>` as the diff base. Read `git diff <base SHA> <head SHA>`.
- Review focus: `<lens from the gate, or latest fix range and prior findings>`. Dismissed findings and reasons: `<ledger link or none>`.

## Read

- `<ticket or spec, changed files, and affected entry points>`
- `<applicable design decision records, standards, and threat model>`
- [Review gate](../../.agents/skills/review-gate/SKILL.md) and, for Learn, the [numbered Learn standards](learn-standards.md).

## Review bar

- Review for `<dark-merge or full>` bar. Activation issue: `<issue URL if the owner designated one>`.
- For work under an activation issue, mark each finding **merge-blocking** if it fails one of the [five merge conditions](../../.agents/skills/review-gate/SKILL.md#bar-for-merging-to-dev) and **activation-blocking** otherwise. Report activation blockers even when the round is clean for merge.
- Activation uses the full Stage A bar on the integrated activation commit. Review the enabled behaviour as well. An open activation blocker must be resolved before enablement.
- Cite the written rule for each finding, including its number for Learn. Send a proposed new rule as a spec question. A concrete defect in behaviour that reaches learners or staff still blocks under the applicable bar.
- Use P0 (critical), P1 (high), P2 (medium) or P3 (low) to describe impact.

## Checks

Run only `<targeted tests and probes>`. CI runs the full suite. Report which checks ran and which were unrun. Stop only processes you started, by PID. Pattern-based kills are prohibited.

## Return

Start with the verdict required by the [review mechanics](../../.agents/skills/review-gate/SKILL.md#review-mechanics-for-all-work). Then report every finding, including activation blockers and P3 findings, using this format:

```text
<P0/P1/P2/P3> | <file:line> | <merge-blocking or activation-blocking, if applicable>
Repro: <concrete steps or input and observed behaviour>
Expected: <required behaviour>
Rule broken: <document and section or rule number, or concrete learner or staff defect>
Evidence and confidence: <observations and confidence>
Suggested fix: <smallest change that restores the required behaviour>
```

Follow with targeted check results, unrun checks and any spec questions.
