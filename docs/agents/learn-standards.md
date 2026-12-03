# Learn standards

Use these rules when implementing or reviewing Learn measurement and the Void. Cite the rule number in findings. The links point to governing contracts, supporting decisions, or dated provisional work.

1. **Ordinary paths use `dev` behaviour.** With the capabilities off, every registered function and HTTP route preserves `dev` behaviour for users with no stored measurement work. An enumerating parity test checks equal document reads and index ranges, allowing at most one extra compact range. Users with stored measurement work follow rule 2 and the activation gate.
   This keeps ordinary costs and behaviour stable. [Dark-merge bar], [owner decision].

Rules 2–11 are **Orchestrator decisions, provisional (owner's standing auto-accept instruction, 2026-12-01)**. Each names the PR or issue carrying the decision.

2. **Rollout flags gate new admission only.** Keep the stored rules for scoring, closing, resuming and discovery across flag changes, including pins, released pins, sealed or scored submissions, converted or legacy bindings and saved history.
   Admitted work must remain interpretable and finishable. Effective when [#624] lands (provisional). Supersedes [snapshots v1] for stored work.

3. **Read and write share an action predicate.** A read model offers an action only when its mutation would accept it under the same conditions.
   Learners need actions they can complete. See the shared discovery and delivery checks in [#624], Stage A round 2.

4. **A learner miss requires positive evidence.** With every gate on, verify presentation and continuous discoverability through what Today or Canvas actually render in `[openAt, closeAt)`. Otherwise close it as system-side.
   Learners can only miss work they had a chance to do. Effective when [#624] lands (provisional). Supersedes [snapshots v1] for missed checks. [#599], item 1.

5. **Close windows from the append-only journal.** Count only events strictly before `closeAt`.
   The same history must yield the same outcome even if the close worker runs late. [#624], deadline journal. [Storage contract], half-open acceptance window.

6. **Serve the prompt and record readiness in one transaction.** Both follow the same decision.
   Readiness must reflect what was actually served. [#624], delivery and presentation coverage.

7. **Incomplete data cannot decide a learner outcome.** Keep verified rows and return a continuation accepted by the same endpoint. If verification remains incomplete past its bound, close as system-side. Today verifies once more after four incomplete attempts or at 24 hours past the deadline and closes as `system_today_unavailable_v1` if the proof remains incomplete.
   A bounded read can resume without losing work or guessing what remains. [#624], Stage A rounds 5 and 8.

8. **Commit authority and safety writes first.** Persist the decision and its safeguards before dependent work proceeds.
   An interrupted follow-up must leave authoritative state intact. [#624], Stage A round 5. [#620], evidence revocation.

9. **Journal system refusals of learner actions.** Clients pass the bound assessment ID so the refusal attaches to that work.
   Closure needs evidence of system-side interruption. [#560], denied teaching facts. [#624], round 31b.

10. **Releasing a pin only unblocks reflow.** The sealed answer stays the scoring authority.
   Reflow can continue without changing the evidence used to score. [#624], provisional pinned-work reflow policy and round 30b.

11. **Scope lookups to the requested target.** Resolve stored measurement or pilot markers for the exact target on ordinary paths. Owner-wide marker lookups are prohibited there.
    Another Void or objective must not affect ordinary work. [#624], round 31b. [#620], pilot scope and ordinary-path parity.

12. **Isolate learners.** Every output reachable by a learner depends only on that learner's data and shared non-learner inputs.
    A learner must never be able to infer another learner's data. [Dark-merge bar], [dashboard decision].

Rules 13–19 follow provisional, auto-accepted amendments to the [dashboard decision]. Update these rules as that record changes. The decision file arrives with [#617].

13. **Fail closed on any access refusal.** Drop held data, hide the surface and its navigation, then rediscover. Reopen only after confirming a live grant. End repeated refusals in a settled state to avoid a refusal and reopening loop.
    Revoked access must take effect across the whole surface. [Dashboard decision].

14. **Give every timer an attempt or epoch.** Cancel superseded timers and have each firing timer check that its attempt or epoch is still current.
    Old work must not settle a new attempt. [Dashboard decision].

15. **Give every open gate or outcome a way to close under ordinary responses.** Keep polling while any gate or outcome is open.
    Normal responses must let the view settle. [Dashboard decision].

16. **Keep one live announcement at a time.** Tie it to the view that issued it and mark it done only after it renders.
    A stale announcement must not replace or suppress the current view's message. [Dashboard decision].

17. **Move focus to the heading only if it would otherwise be lost during an action.** Once the action settles, focus its own control if enabled, otherwise an enabled Try again, otherwise the heading. Respect focus the user has moved. Copy leaves focus on Export.
    Keyboard users keep a stable place during the action and a usable next step. [Dashboard decision].

18. **Banners name only enabled controls.** Every settled view other than success offers recovery, except not-found, denied and the neutral signed-out shell.
    A reader can act on the guidance the view gives. [Dashboard decision].

19. **Label an unconfirmed seal as unconfirmed and offer Try again.** Paging a seal after a refused page and announcing it as sealed require fresh exact confirmation for that seal, issued after its latest refused page if any. Withdrawal requires two matching exact unavailable confirmations after the seal's verification.
    The report view must follow current verified evidence. [Dashboard decision].

20. **Learners only answer questions.** Keep criteria, rubrics, weights and mastery calculations out of learner UI. Owner preference (2026-11-05). Answer keys, rubrics, measurement items and mastery decisions use T0 content only.
    Revealing how evidence is scored can change the evidence itself. [Delayed-check design], [disclosure contract]. [ADR-0009] covers the T0 requirement.

[Dark-merge bar]: https://github.com/wescodess/budds/issues/642#dark-merge-bar
[Owner decision]: https://github.com/wescodess/budds/issues/355#issuecomment-7383950325
[Snapshots v1]: ../operations/learn-v2-measurement-snapshots.v1.md#delayed-due-work-coverage
[Storage contract]: ../plans/learn-v2-c1-storage-contract.md#522-report-source-v4-cold-replacements
[#560]: https://github.com/wescodess/budds/issues/560
[#599]: https://github.com/wescodess/budds/issues/599
[#617]: https://github.com/wescodess/budds/pull/617
[#620]: https://github.com/wescodess/budds/pull/620
[#624]: https://github.com/wescodess/budds/pull/624
[Dashboard decision]: ../design/learn-baseline-dashboard/decision.md
[Delayed-check design]: ../design/learn-delayed-check/decision.md#product-decisions-carried-into-the-build
[Disclosure contract]: https://github.com/wescodess/budds/issues/373
[ADR-0009]: ../adr/0009-allow-labelled-model-knowledge-as-a-teaching-tier.md
