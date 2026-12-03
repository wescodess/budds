---
status: accepted
---

# Bind sequencing experiments to Milestone Revisions

## Context

The v1 experiment assigns a policy per authenticated learner. Phase F compares sequencing at eligible milestones, so a learner can contribute multiple decisions under a separate analysis contract. [Milestone experiment decision](https://github.com/wescodess/budds/issues/481#issuecomment-7385196215)

## Decision

Convex randomizes fixed or adaptive sequencing once per authenticated learner, Milestone Revision, and frozen analysis version. A Milestone Revision identifies the exact milestone in an accepted Blueprint revision. Keep the assignment immutable across retries, link graph successors to the original assignment, and record delivered exposure separately. The first protocol uses Today and names one measurement objective per milestone before trial cold delivery or assignment. Link the preassigned held-out outcomes and compare day-30 Verified Learning Gain by assigned arm, with repeated decisions clustered by learner.

## Consequences

The learner-level v1 contract stays intact. Assignments remain in the analysis population after their original outcome windows close, including when no treatment was delivered or outcomes are missing. Phase F stays default-off. Sample size, accrual caps, coverage and precision floors, and the minimum practical gain must be settled and frozen in the approved preregistration before enrollment.
