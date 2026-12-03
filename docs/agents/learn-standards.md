# Learn standards

Use these rules when implementing or reviewing Learn measurement and the Void. Cite the rule number in findings. The sources record the underlying decision or contract.

1. **Ordinary paths use `dev` behaviour.** Each learner-facing entry point first resolves stored measurement work or pilot scope for the exact target. If neither applies, run the unchanged `dev` path. An enumerating parity test checks equal document reads and index ranges, allowing at most one extra compact range. Bytes may grow with stored size.
   This keeps ordinary learner costs and behaviour stable. [Readiness], [dark-merge bar].

2. **Rollout flags gate new admission only.** Keep the stored rules for scoring, closing, resuming and discovery across flag changes, including pins, released pins, sealed or scored submissions, converted or legacy bindings and saved history.
   Admitted work must remain interpretable and finishable. [Readiness], [evidence integrity].

3. **Read and write share an action predicate.** A read model offers an action only when its mutation would accept it under the same conditions.
   Learners need actions they can complete. [Convex authority], [readiness].

4. **A learner miss requires positive evidence.** With every gate on, the check must be discoverable through what Today or Canvas actually render throughout the window from `openAt` through `closeAt`. Otherwise close it as system-side.
   Learners can only miss work they had a chance to do. [Readiness holds].

5. **Close windows from the append-only journal.** Count only events strictly before `closeAt`.
   The same history must yield the same outcome even if the close worker runs late. [Readiness holds], [evidence integrity].

6. **Serve the prompt and record readiness in one transaction.** Both follow the same decision.
   Readiness must reflect what was actually served. [Readiness holds], [Convex authority].

7. **Incomplete data cannot decide an outcome.** Keep verified rows and return a continuation accepted by the same endpoint.
   A bounded read can resume without losing work or guessing what remains. [Convex authority], [readiness].

8. **Commit authority and safety writes first.** Persist the decision and its safeguards before dependent work proceeds.
   An interrupted follow-up must leave authoritative state intact. [Convex authority].

9. **Journal system refusals of learner actions.** Clients pass the bound assessment ID so the refusal attaches to that work.
   Closure needs evidence of system-side interruption. [Readiness holds].

10. **Releasing a pin only unblocks reflow.** The sealed answer stays the scoring authority.
    Reflow can continue without changing the evidence used to score. [Evidence integrity], [readiness].

11. **Scope lookups to the requested target.** Resolve markers for that exact target on ordinary paths. Owner-wide marker lookups are prohibited there.
    Another Void or objective must not affect ordinary work. [Dark-merge bar], [readiness holds].

12. **Isolate learners.** Every output reachable by a learner depends only on that learner's data and shared non-learner inputs.
    A learner must never be able to infer another learner's data. [Dashboard decision], [readiness].

13. **Fail closed on any access refusal.** Drop held data, hide the surface and its navigation, then rediscover. Reopen only after confirming a live grant. End repeated refusals in a settled state to avoid a refusal and reopening loop.
    Revoked access must take effect across the whole surface. [Dashboard decision].

14. **Give every timer an attempt or epoch.** Cancel superseded timers and have each firing timer check that its attempt or epoch is still current.
    Old work must not settle a new attempt. [Dashboard decision].

15. **Give every open gate or outcome a way to close under ordinary responses.** Keep polling while any gate or outcome is open.
    Normal responses must let the view settle. [Dashboard decision].

16. **Keep one live announcement at a time.** Tie it to the view that issued it and mark it done only after it renders.
    A stale announcement must not replace or suppress the current view's message. [Dashboard decision].

17. **Keep focus on the heading while an action runs.** After it settles, return focus to its own control if enabled, then the first enabled action, then recovery. Respect focus the user has moved.
    Keyboard users need a stable place during the action and a usable next step. [Dashboard decision].

18. **Banners name only enabled controls.** Every settled view other than success offers recovery.
    A reader can act on the guidance the view gives. [Dashboard decision].

19. **Show only verified data.** Displaying or announcing a sealed report requires a fresh exact confirmation issued after that seal's latest refused read. Withdrawal requires two matching exact confirmations.
    The report view must follow current verified evidence. [Dashboard decision].

20. **Learners only answer questions.** Keep criteria, rubrics, weights and mastery calculations out of learner UI.
    Revealing how evidence is scored can change the evidence itself. [Source-bound assessment], [readiness].

[Dark-merge bar]: https://github.com/wescodess/budds/issues/642#dark-merge-bar
[Readiness]: ../operations/learn-v2-measurement-readiness.md
[Readiness holds]: ../operations/learn-v2-measurement-readiness.md#pending-owner-work-before-collection
[Convex authority]: ../adr/0006-keep-learn-v2-authority-in-convex.md
[Evidence integrity]: ../adr/0007-preserve-learn-v2-evidence-integrity-through-deletion.md
[Source-bound assessment]: ../adr/0009-allow-labelled-model-knowledge-as-a-teaching-tier.md
[Dashboard decision]: https://github.com/wescodess/budds/blob/1548271401f374fd396ece2a14af4fc0f1f06042/docs/design/learn-baseline-dashboard/decision.md
