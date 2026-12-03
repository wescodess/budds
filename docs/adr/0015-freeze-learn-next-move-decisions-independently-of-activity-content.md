---
status: accepted
---

# Freeze Learn next-move decisions independently of activity content

## Context

The current pure router records a recommendation and its replay inputs, while the activity writer validates content and evidence independently. Phase F needs to bind the selected move to the activity and account for evidence or authority that changes before work starts. [Next-move planner decision](https://github.com/wescodess/budds/issues/478#issuecomment-7384763485)

## Decision

At the authoritative Convex opportunity boundary, persist a versioned, bounded snapshot and the single move derived by the pure planner. Bind generation, admission, and replay to that decision and check live authority at the point of use. Keep the frozen planner facts and their digests separate from the Learner Brief and generated content. Admit Phase F prospectively behind a default-off server capability and an immutable teaching-epoch binding. Ordinary and baseline work use their pinned policies.

## Consequences

New evidence can invalidate unstarted work and trigger a linked decision when the opportunity is still eligible. Admitted work resumes from the original activity and submission pins under live authority. Saved responses and treatment history keep their original identity. Replay uses the original snapshot and policy version, and returns unavailable if the original inputs or version can no longer support exact replay.
