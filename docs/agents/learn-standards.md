# Learn standards

Use this index when implementing or reviewing Learn measurement and the Void. Cite the entry number in findings.
Each entry is a summary. Where it differs from the linked source, the source governs.

1. **Ordinary paths.** With capabilities off, registered functions and HTTP routes preserve `dev` behaviour and cost for users without stored measurement work. [Dark-merge bar].

Rules 2–11 are **Orchestrator decisions, provisional (owner's standing auto-accept instruction, 2026-12-01)**.

2. **Stored authority during rollback.** Admitted, stored work keeps its own authority through rollback. Live dispatch and disclosure gates still apply while a capability is off.
   Effective when [#624] lands (provisional) and supersedes [snapshots v1] for stored work. [Rollback contract].
3. **Action availability.** Read models and mutations use the same action predicate. [#624], Stage A round 2.
4. **Learner misses.** Verify presentation, reachability and window coverage. The check must remain playable for the protocol's minimum interval after verified presentation. A late first presentation cannot count as a learner miss.
   Effective when [#624] lands (provisional) and supersedes [snapshots v1] for missed checks. [Admission and outcome policy], [#599].
5. **Deadline decisions.** Close from the append-only journal using the exclusive `closeAt` cutoff. [Window journal], [storage contract].
6. **Prompt readiness.** Serve the prompt and record readiness as one transactional decision. [Today admission contract].
7. **Incomplete evidence.** Keep verified rows and return a continuation the endpoint accepts. Incomplete evidence never decides a learner miss, capacity loss or skip.
   Deferred close-outs that remain incomplete after their bound close as system-side. [Incomplete reads], [bounded close-outs].
8. **Write order.** Commit authority and safety writes before dependent work. [#620], evidence revocation. [Incomplete reads], authority-change journal.
9. **System refusals.** Journal refused learner actions against the assessment ID supplied by the client. [#560], [rollback contract].
10. **Pin release.** Releasing a pin allows reflow and preserves the sealed answer as scoring authority. [Rollback contract].
11. **Lookup scope.** Resolve markers for the addressed target on ordinary paths. [Rollback contract], [#620] pilot scope.

12. **Learner isolation.** Keep each learner's reachable output independent of other learners' data. [Dark-merge bar], [dashboard decision].

Rules 13–19 follow provisional, auto-accepted amendments to the [dashboard decision].

13. **Access refusal.** Drop held data, hide the surface and navigation, and rediscover. Reopen only after confirming a live grant, with recovery bounded by the refusal gate. [Dashboard decision].
14. **Timers.** Scope timers to an attempt or epoch. Cancel superseded timers and check that each firing timer is current. [Dashboard decision].
15. **Settlement.** Give each open gate or outcome a settlement path under ordinary responses and keep polling while it is open. [Dashboard decision].
16. **Announcements.** Allow one live announcement at a time, owned by its issuing view and marked done after render. [Dashboard decision].
17. **Focus handoff.** Use the dashboard's focus handoff when an action would otherwise lose focus. Export is the origin for Copy, and the same handoff applies while the clipboard write is pending. [Dashboard decision], [Copy focus amendment].
18. **Recovery.** Banners name enabled controls. Settled views other than success offer recovery, except not-found, denied and the neutral signed-out shell. [Dashboard decision].
19. **Seal verification.** Show unconfirmed seals with Try again. Follow the exact-read rules for refused pages, sealed announcements and withdrawal. [Dashboard decision].

20. **Learner answers.** Learners answer questions, with criteria, rubrics, weights and mastery calculations kept out of their UI. [Owner direction]. [ADR-0009] governs T0 content.

Move the readiness and dashboard links to their `dev` paths once [#624] and [#617], respectively, merge.

[Dark-merge bar]: https://github.com/wescodess/budds/issues/642#dark-merge-bar
[Snapshots v1]: ../operations/learn-v2-measurement-snapshots.v1.md#delayed-due-work-coverage
[Storage contract]: ../plans/learn-v2-c1-storage-contract.md#522-report-source-v4-cold-replacements
[#560]: https://github.com/wescodess/budds/issues/560
[#599]: https://github.com/wescodess/budds/issues/599
[#617]: https://github.com/wescodess/budds/pull/617
[#620]: https://github.com/wescodess/budds/pull/620
[#624]: https://github.com/wescodess/budds/pull/624
[Today admission contract]: https://github.com/wescodess/budds/blob/feat/learn-c5-today-admission-ledger/docs/operations/learn-v2-measurement-readiness.md#621-today-admission-and-expiry-hold
[Admission and outcome policy]: https://github.com/wescodess/budds/blob/feat/learn-c5-today-admission-ledger/docs/operations/learn-v2-measurement-readiness.md#admission-and-outcome-policy
[Incomplete reads]: https://github.com/wescodess/budds/blob/feat/learn-c5-today-admission-ledger/docs/operations/learn-v2-measurement-readiness.md#stage-a-round-5
[Bounded close-outs]: https://github.com/wescodess/budds/blob/feat/learn-c5-today-admission-ledger/docs/operations/learn-v2-measurement-readiness.md#stage-a-round-8
[Window journal]: https://github.com/wescodess/budds/blob/feat/learn-c5-today-admission-ledger/docs/operations/learn-v2-measurement-readiness.md#stage-a-round-21
[Rollback contract]: https://github.com/wescodess/budds/blob/feat/learn-c5-today-admission-ledger/docs/operations/learn-v2-measurement-readiness.md#pinned-measurement-work-defers-reflow
[Dashboard decision]: https://github.com/wescodess/budds/blob/feat/learn-c8-baseline-dashboard/docs/design/learn-baseline-dashboard/decision.md
[Copy focus amendment]: https://github.com/wescodess/budds/blob/feat/learn-c8-baseline-dashboard/docs/design/learn-baseline-dashboard/decision.md#2026-12-03-held-reports-sticky-read-failures-open-refresh-outcomes-and-action-focus-provisional
[Owner direction]: https://github.com/wescodess/budds/issues/515#issuecomment-6733094990
[ADR-0009]: ../adr/0009-allow-labelled-model-knowledge-as-a-teaching-tier.md
