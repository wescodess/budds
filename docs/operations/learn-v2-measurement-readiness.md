# C6.4 deterministic collection handoff

This is synthetic application evidence for [#440](https://github.com/wescodess/budds/issues/440). Normal merge `ef8b359f` brings in `dev` at `c7a20760`, including [#600](https://github.com/wescodess/budds/pull/600)'s post-seal citation filtering. It retains `0db29ba8` and its #559/#560 activation checklist, the earlier merge `65b34eb6` with [#586](https://github.com/wescodess/budds/pull/586)'s Canvas continuation correction, and the #582, #581 and #576 integrations. Report computation remains `learn-v2.report-code.c6.2.v9`, report/source versions remain v3/v4, and check surface remains distinct from teaching flow. Authored changes are tests, fixtures and this handoff; no production code, schema, capability default, UI, deployment or provider spend is changed here.

## Registered proof

The entire `learnAssessmentCatalogs` row is fixture-seeded: `measurementCapability: { enabled: true }`, which admission, due work, Today and item publication require, plus `instrumentationEpoch`, `historyCompleteness: prospective_complete`, `historyBasisVersion` and `historyCoverageWatermark`. Watermark history coverage (`historyCoverage: complete`) is also a fixture-seeded owner attestation. No registered command or migration yet creates the catalog, enables measurement for a learner or provisions either attestation. The production fact writer creates watermark history coverage as `unknown`; without reviewed coverage attestation, reports retain unknown source coverage and population with null all-eligible bounds. The registered watermark control exercises that server-created watermark path while retaining the synthetic catalog needed for admission. Catalog creation, per-learner measurement enablement and both attestations are a measurement activation hold tracked in [#604](https://github.com/wescodess/budds/issues/604).

The fixture owns accepted synthetic T0/source/Blueprint/plan/case inputs and an explicitly synthetic frozen protocol. Family generation, validation and publication use registered item commands; teaching publication uses `commitSessionContentCandidate`. The existing instructional registration service binds the published blocks to their accepted source. Enrollment, delivery grants, response acceptance, scoring reservation/execution/commit and replay use the actual server commands, which depend on that fixture-only enablement. Provider and semantic-validation adapters supply fixture results without a second persistence path. No fixture inserts an attempt, mastery record or Independent claim into a collection journey. Unknown and assisted cases inject declared adverse exposure inputs before real acceptance.

Three 30-learner cohorts cover Today/Today, Today/Canvas and Canvas/Canvas. Each repeats ten scenarios three times: gain, negative gain, non-returner, absent cold, missed day 7, below-Independent day 30, failed first next check followed by a day-30 pass, unknown assistance, assisted work and accepted-but-unscored work. Three repetitions keep the smallest nonempty missing-data bound subset at six learners, above the publication minimum of five. Native Convex transaction limits remain enabled. Both virtual windows use #572's registered one-minute cron, durable queue and scheduled workers. Snapshot scheduling has a finite 4,000-iteration fixture drain; production continuation bounds stay unchanged.

Both Today surfaces use unchanged teaching and canonical `submitMasteryAttempt` commits. The bound Today regression matches #582's start/deliver/commit order and requires one validated stored claim, the original day-7 link/back-reference, Independent mastery and immutable teaching content. Registered instructional journeys deliver the ready lesson before opening their ordinary application; integrated browser command ordering remains a separate UI check.

The Canvas journey now uses the original instructional session and a dedicated cold-check session. It seals and scores the cold response, reads real post-seal feedback and the lesson after a valid miss, and exercises `publishFeedback`, `openPractice`, both eligible help kinds and formative response replay. `startCanvasSession` then starts the original session's canonical application. Canvas acceptance and `learnAdaptive.submitResponse` produce the real Independent attempt and claim. The application response has the Canvas surface, the teaching receipt has `learn-v2.instructional-flow.v2_canvas.v1` provenance, and the assignment retains `v2_canvas` without `mixed_flow`. Start, response and score replays retain one application, one teaching receipt and one claim. Cold-check, accepted-response and instructional-content pins remain unchanged. Opening the application withholds post-seal help until it is sealed, and post-Independent practice uses the real runtime.

Every eligible Canvas learner commits through this path. Three Canvas learners have no accepted cold response: continuation returns `not_sealed`, leaves the instructional session unchanged and creates no Independent application or claim. They remain in the original episode denominators. Thus Canvas has 27 real claims; each Today surface has 30. The complete practice/help/replay assertions run once per scenario. They never substitute formative work for an Independent claim. Bound Today journeys also read #581 pointer v2 topic/timing at cold, day 7 and day 30.

Independent expectations are:

| Metric | Original denominator | Observed | Point | All-eligible bounds |
| --- | --- | --- | --- | --- |
| Day-7 VLG, each flow/surface | 30 episodes | 12 pairs | 25 percentage points | [0, 70] |
| Day-30 VLG, each flow/surface | 30 episodes | 21 pairs | 400/7 percentage points | [30, 70] |
| First-next-check false mastery, each Today surface | 30 claims | 15 checked, 6 failed | 2/5 | [1/5, 7/10] |
| First-next-check false mastery, Canvas/Canvas | 27 claims | 12 checked, 6 failed | 1/2 | [2/9, 7/9] |

Both episode and learner weightings are asserted. Missing outcomes keep all-eligible point estimates null. Per ten scenarios, day-7 observed gains are `100, -100, 100, 0`; five missing delayed endpoints with cold zero contribute [0,100], and absent cold contributes [-100,100]. At day 30 seven observed gains sum to 400; two missing delayed endpoints contribute [0,100] each and absent cold contributes [-100,100]. Repeating each scenario three times preserves the means and bounds. Canvas's three absent-cold learners contribute no claims or checked claims; six confirmed failures and 15 unresolved claims remain over its 27-claim denominator. A later pass never replaces the fixed first-slot failure.

The trusted report starts with the approved synthetic roster, pins owner watermarks, reads multiple bounded source pages, seals through the scheduled snapshot services and reads multiple audited aggregate pages. Each cohort must have exactly 60 unique assignment/horizon episodes, and each claim must have a unique learner, claim key and basis attempt. Source strata resolve through the report contract, including legacy optional surface fields; published cells explicitly retain the correct flow/check-surface pair. The actual Node CLI replays retained normalized inputs from a temporary file, producing cells identical to the online report. Its readiness remains `sourceAdmission: pending`, `viewerGrant: unverified_offline`, `realObservations: unverified_offline` and `baselineCapture: unproven`.

A mixed 20-learner report separately distinguishes Today/Today, Today/Canvas, Canvas/Canvas and a second observed scorer upstream on Today/Today. Each group has five pairs and gain 100 at day 7. The two observed identities under one frozen binding retain unknown population and null all-eligible bounds; the other groups retain their five-episode denominators and [100,100] bounds. Flow, surface and observed scorer identity cannot pool.

Controls include unauthorized direct report/export/download RPCs, unaudited legacy-query refusal, owned metadata exports and foreign export denial, answer/private-scoring canaries, immutable acceptance/case/scorer pins, scorer replay without another dispatch, integrity invalidation and physical source purge. Invalidated online readers withhold aggregates while retained snapshot inputs stay frozen. All 149 disclosure inventory surfaces have explicit owner/test mappings, including the Canvas continuation entry and #600's post-seal citation resolver. Every measurement table remains enumerated for export and bounded deletion. The separate deletion control's sentinels never enter collection reports or the CLI. Operational/outcome metrics stay fixture-only and experiment assignment stays authenticated-learner v1.

## Proof boundaries

The former original-session Canvas blocker is replaced by a positive registered control and the Canvas collection/report journey. These are fresh-layout, no-reflow C6 journeys. The focused transition suite supplies separate runtime reflow coverage; this collection matrix does not establish post-reflow C6 reporting. Already-converted Canvas layouts and previously started continuations without the new cold-check stamp are outside the proof and have no migration here. No deployed database inventory was inspected.

Collection remains subject to the owner work below, including #599's activation holds. Browser/device behavior, live semantic/provider adapters, deployment, real baseline/outcomes and production capacity/concurrency are unproven. Successful synthetic execution is not collection or release permission.

## Review-fix validation

On 2026-12-01, the complete command proof passed **9/9 tests** in 155.65 seconds, followed serially by passing application and Convex typechecks (646 index names validated). Canvas checks score through `learnAdaptive.submitResponse`; `scoreMasterySubmission` remains the immutable scoring replay assertion. The new registered control omits fixture watermark seeding: server-created watermarks retain unknown history, six comparable day-7 pairs retain observed gain 100, and source coverage/population remain unknown with null all-eligible values and bounds. Catalog admission still uses the synthetic owner attestation described above.

With the CI test environment variables loaded (see `.github/workflows` and `.env.example`), commands ran separately in this order:

```sh
pnpm exec vitest run convex/learnV2Measurement.e2e.test.ts --maxWorkers=1 --testTimeout=30000 --reporter=verbose
pnpm typecheck
pnpm typecheck:convex
```

No other suite imports the changed command fixture. Broader suites, build, full verification, beta, deployed/browser/provider behavior and real collection remain unproven at this updated head. The final-head independent review ledger remains with the orchestrator.

## Citation inventory validation

After merging #600, the inventory control reproduced A2's `expected length of 4 but got 5` failure. The fixture now maps `learnV2PostSealTeaching.getPostSealCitationSource` to owner `C5.6 #535` and `convex/learnV2PostSealRuntime.test.ts`. The proof requires all five audited post-seal surfaces and retains exact inventory equality, uniqueness and existing-test checks across 149 mappings.

On 2026-11-26, **67 tests across three complete files passed**: command proof 8/8, report contract 7/7 and CLI 52/52. Each file ran serially with one worker, followed by both typechecks; 646 Convex index names were validated. The complete proof took 155.11 seconds with no timeout. All three collection journeys, Canvas original-session continuation and exact C6 flow/surface/denominator assertions hold with #600's citation filtering. No journey fixtures or accounting expectations changed.

With the CI test environment variables loaded (see `.github/workflows` for CI configuration and `.env.example` for application placeholders), exact passing commands, run separately in order:

```sh
pnpm exec vitest run convex/learnV2Measurement.e2e.test.ts --maxWorkers=1 --testTimeout=30000 --reporter=verbose
pnpm exec vitest run convex/learnV2MeasurementReportContract.test.ts --maxWorkers=1 --testTimeout=30000
pnpm exec vitest run scripts/learn-v2-measurement-report.test.ts --maxWorkers=1 --testTimeout=30000
pnpm typecheck
pnpm typecheck:convex
```

The broader suites below, including the citation resolver's runtime suite, were not rerun in this follow-up. Build, full verification and beta remain with the orchestrator's exact runner. No live providers or production operations ran.

## Previous focused validation

The earlier pass at `ebb34add` ran focused suites and both typechecks locally, serially with one worker. Each test invocation used `--testTimeout=30000`; existing explicit per-case deadlines, including the 300-second cohort budget, remained unchanged. Build, full `pnpm verify` and `pnpm verify:learn-v2-beta` were not run here; the orchestrator's exact runner owns the full gates at the final head. These results are historical and grant no pass at the updated head.

On 2026-11-26, **1,544 tests across 18 complete files passed**, followed by both typechecks. The whole eight-case command-proof file passed together (175.35 seconds). No timeout occurred in this serial run. The added Canvas contract, ordinary Canvas and capability-off controls all passed.

| File or check | Result |
| --- | --- |
| `convex/learnV2Measurement.e2e.test.ts` | 8 passed |
| `convex/learnV2MeasurementReportContract.test.ts` | 7 passed |
| `convex/learnV2MeasurementReports.test.ts` | 82 passed |
| `convex/learnV2C5ReportsIntegration.test.ts` | 14 passed |
| `shared/learn-v2-measurement-report.test.ts` | 75 passed |
| `scripts/learn-v2-measurement-report.test.ts` | 52 passed |
| `convex/learnV2TodayDelivery.test.ts` | 151 passed |
| `convex/learnV2TodayPointers.test.ts` | 356 passed |
| `convex/learnV2CanvasContract.test.ts` | 131 passed |
| `convex/learnAdaptiveCanvas.test.ts` | 40 passed |
| `convex/learnV2CanvasPreparationOff.test.ts` | 1 passed |
| `convex/learnV2PostSealRuntime.test.ts` | 73 passed |
| `convex/learnV2PostSealTransitions.test.ts` | 120 passed |
| `convex/learnV2PostSealTeaching.test.ts` | 215 passed |
| `convex/learnV2PostSealStorage.test.ts` | 23 passed |
| `convex/learnV2DisclosureOffParity.test.ts` | 77 passed |
| `server/api/disclosure-off-parity.test.ts` | 47 passed |
| `tests/component/learn-adaptive/ready-session-canvas.test.ts` | 72 passed |
| `Nuxt typecheck` | Passed |
| `Convex typecheck` | Passed; 646 index names validated |

A development cohort probe initially required an optional stored `checkSurface` field. The assertion now uses the report contract's surface resolver for source records, while published cells still require the explicit Canvas surface. The complete proof above passed after that correction; no production change was needed. Historical 50-learner proof timeouts from earlier heads are not evidence at this head.

With the CI test environment variables loaded (see `.github/workflows` for CI configuration and `.env.example` for application placeholders), exact passing commands, run separately in the order shown:

```sh
pnpm exec vitest run convex/learnV2Measurement.e2e.test.ts --maxWorkers=1 --testTimeout=30000 --reporter=verbose
pnpm exec vitest run convex/learnV2MeasurementReportContract.test.ts --maxWorkers=1 --testTimeout=30000
pnpm exec vitest run convex/learnV2MeasurementReports.test.ts --maxWorkers=1 --testTimeout=30000
pnpm exec vitest run convex/learnV2C5ReportsIntegration.test.ts --maxWorkers=1 --testTimeout=30000
pnpm exec vitest run shared/learn-v2-measurement-report.test.ts --maxWorkers=1 --testTimeout=30000
pnpm exec vitest run scripts/learn-v2-measurement-report.test.ts --maxWorkers=1 --testTimeout=30000
pnpm exec vitest run convex/learnV2TodayDelivery.test.ts --maxWorkers=1 --testTimeout=30000
pnpm exec vitest run convex/learnV2TodayPointers.test.ts --maxWorkers=1 --testTimeout=30000
pnpm exec vitest run convex/learnV2CanvasContract.test.ts --maxWorkers=1 --testTimeout=30000
pnpm exec vitest run convex/learnAdaptiveCanvas.test.ts --maxWorkers=1 --testTimeout=30000
pnpm exec vitest run convex/learnV2CanvasPreparationOff.test.ts --maxWorkers=1 --testTimeout=30000
pnpm exec vitest run convex/learnV2PostSealRuntime.test.ts --maxWorkers=1 --testTimeout=30000
pnpm exec vitest run convex/learnV2PostSealTransitions.test.ts --maxWorkers=1 --testTimeout=30000
pnpm exec vitest run convex/learnV2PostSealTeaching.test.ts --maxWorkers=1 --testTimeout=30000
pnpm exec vitest run convex/learnV2PostSealStorage.test.ts --maxWorkers=1 --testTimeout=30000
pnpm exec vitest run convex/learnV2DisclosureOffParity.test.ts --maxWorkers=1 --testTimeout=30000
pnpm exec vitest run server/api/disclosure-off-parity.test.ts --maxWorkers=1 --testTimeout=30000
pnpm exec vitest run --config vitest.config.component.ts tests/component/learn-adaptive/ready-session-canvas.test.ts --maxWorkers=1 --testTimeout=30000
pnpm typecheck
pnpm typecheck:convex
```

Independent review and its final-head ledger remain required under [review-gate](../../.agents/skills/review-gate/SKILL.md); no gate pass is claimed here.

## C1.4 dashboard contract

The dashboard calls `discoverReports` as a read-only mutation on entry and refreshes discovery at the next grant expiry. It discards the expired grant and report state at `expiresAt`. Use `enrollableFrom` as the start of a grant's first refresh range. For later refreshes, use the latest run's enrollment range. Pass its ID to `readReportManifest` to recover the last readable seal for its range even when a refresh fails. Use the returned sealed ID and cutoff for display. Pass `exactRun: true` to read the refresh receipt directly. The manifest, cells and export require audited access, including fresh grant and source invalidation checks. The grant list is empty while reports are disabled.

New reports can describe Today, Today with Canvas check and Canvas separately. An unpublished population that the matching frozen protocol excludes can show “Not admitted” and a protocol value of zero admitted. Empty and sub-threshold populations share `withheld`. Overlapping ranges could expose a single assignment by subtraction, so `considered` is always null. When a terminal run releases no report, its receipt is `failed` with the single reason `report_unavailable` and no population summary. V3 manifests and aggregate exports omit the synthetic marker. The dashboard treats every v3 report's provenance as unknown.

Registered fixtures exercise these shapes and the suppressed and disabled states. They leave live provenance, collection readiness and the activation holds below pending. Dashboard integration remains with C8.1. [C1.4 public contract](../plans/learn-v2-c1-public-api-contract.md#c14-dashboard-discovery-and-sealed-metadata)

## Pilot inventory before activation

After provisioning and before admitting learners, run the internal inventory mutation `learnV2PilotRetirement:readActivationInventoryPage` in the target environment. Start with the pilot `markerId`, `tableIndex` set to `0`, and `cursor` set to `null`. Submit each returned `next` with the same marker ID until `next` is `null`. Use one deployment throughout and restart from page zero if pilot records or their references change during the run. The scan confirms the owned folder, Void, stable blueprint, blueprint revision, and fixed objective on every page. The folder and Void tags and the owner's pilot summary must agree with the marker. Each root must have exactly one live membership with the correct table. The scan reads scoped tables across accounts and pages through the marker's membership index. Every membership row must name a valid table and ID and have an owner-matched entry in `learnPilotContentIds`, even if its target expired. A missing or mismatched registry entry holds activation. Every stored application reference on a verified pilot member must resolve to a live row. A verified member in an ordinary-only export collection with a scoped index must carry the corresponding pilot tag.

For other rows, the scan checks indexed pilot membership, then follows live targets. If a normalized target is missing, the scan consults its ID in the pilot content registry. An ID in the registry holds activation, including after retirement. A missing ID outside the registry is treated as ordinary. This applies to all reference shapes, including saved folder scopes, signed chat references, course and quiz sources, and encoded storage cleanup IDs. The task table scan checks scope and known result references, including the document ID saved at ingestion completion. Document-side traversal checks indexed membership and registry provenance and skips unregistered ingestion payloads. Malformed references that require a specific ID type still hold activation.

Each call reads one table page with up to 8 returned rows, a 9-row scan ceiling, and a 512 KiB scan threshold. Root checks use up to six membership ranges and six content registry ranges. A populated active blueprint revision must match the pilot owner, Void and blueprint and have live membership and a registry entry. Each scanned content row adds at most one membership range, and each checked membership adds at most one registry range. Referenced-target membership, document and registry lookups share a limit of 512 reads per page. The scan follows up to 2,048 traversal steps and stops at 10 MiB of transaction reads. A crossing document read can add up to 1 MiB. When traversal reaches its per-page budget, the cursor stays on the current row and carries the next reference offset, up to 64 path frames with child offsets, and any findings. The first stored frame starts an absolute 24-hour deadline. Every subsequent continuation carries the same walk ID and deadline through ordinary pagination and table transitions. Every resume and cached replay checks that deadline, even when cleanup is pending. An expired or removed walk returns `restart_required` and holds activation until a new scan completes. The mutation writes only inventory state and its owner index. Retirement clears this state. Account deletion invalidates and drains every walk indexed to that account before reporting completion. Wide reference lists and deep histories can span multiple calls. The row is counted once traversal completes. An unresolved row increments `unresolvedRows`. Record an incomplete run if any row is unresolved, a call errors, or a continuation fails to advance.

- No legacy assistant message in an ordinary conversation has a stored folder or document source under the pilot, including `helpScope.references` and stored audio interjection context. The registered append command checks the conversation and submitted provenance or interjection IDs before writing.
- No classic generation rows, including tasks, conversations, courses, flashcards, quizzes, or audio overviews, are rooted in the pilot or point into it through secondary sources or destinations. The pilot has no learner notes, uploads, imported documents, or subfolders. No pending cleanup row points to such a resource, including `pendingCleanup.documentId` values encoded as `audio-interjection:<id>` for V2 audio interjections.
- No contribution in an ordinary thread has a `sourceIdentity` under the pilot. Resolve each identity using `sourceFeature` and check chat messages, quizzes, flashcard room versions, audio overviews, and documents. Check the optional evidence snapshot separately.
- No ordinary folder preference points to a pilot folder or document. Pilot-linked native records belong to the pilot owner and have indexed membership and a content-registry entry.
- The fixed objective on the marker is the only objective linked to the pilot. Check objectives attached through blueprint revisions and objective references on every pilot member, including a study session's `primaryObjectiveId`.
- Sealed-cold assignment anchors and clocks reference live response rows. An enrollment anchor, its delayed clocks and their stored report copies carry the key of the admitted assignment.

Keep a completion record with the marker ID, deployment and commit, UTC completion time, table names and indexes, pages and rows checked per table, and totals for `unresolvedRows`, `classicOrForeignRows`, `chatSources`, `contributionSources`, `cleanupReferences`, `savedScopes`, and `extraObjectives`. Record `next: null`, confirm consecutive coverage from table index `0` through `tableCount - 1`, and record zero for every total. A match or incomplete record holds activation until the scope is resolved and checked again.

Pilot novelty uses the learner's existing exposure rows across ordinary and pilot scope. New grants have a private stimulus index key on the existing exposure row. Older grants resolve through their stored case IDs. Only pilot exposures create the separate hash history that survives retirement and appears in personal export. Ordinary grants keep the `dev` export collections. Verify that exposure before delivery prevents an ungranted cold or delayed check from counting as a learner miss. Expiry uses exposures before the check window closed, and a successful grant fixes the novelty decision for that check. Episode and first-check reports classify the stored `novel_item_unavailable` reason as `invalid_item_novelty`. An incomplete legacy lookup remains retryable until the verification deadline. Persistent verification failure settles as system-side unavailability.

Today teaching and scoped help lock only while a pilot check is actionable. Accepted cancellation, novelty loss, delivery denial, access revocation, surface loss, or retirement releases that lock. The lifecycle keeps the check for settlement or retirement cleanup. Incomplete verification remains retryable. An unanswered check can count as a learner miss only if a witness establishes a discoverable, playable route at `openAt` and the durable delivery facts establish continuous access through the exclusive `closeAt`. Late or missing readiness and any interruption classify the unanswered check as `evidence_unavailable`. An independently recorded deletion, revocation, denial, surface loss, proof withdrawal or exposure that defeats novelty takes precedence over learner abandonment when effective in `[openAt, closeAt)`. Proof withdrawal revokes live evidence access and seals immediately. The effect of a withdrawal already in force at opening starts at `openAt` for that window. Events effective at `closeAt` or later leave historical validity and disposition counts unchanged. A source purge or proof withdrawal excludes affected scores from gain and false-mastery estimates and counts the exclusions separately.

The historical validity and separate exclusion count apply to pilot checks. Ordinary report rebuilds use their stored integrity facts and count purged scores as `evidence_unavailable`.

| Report counters | Basis |
| --- | --- |
| `considered`, `notAdmitted`, horizon and window counts, `maturedEpisodes`, `maturedClaims`, `operationallyEligible`, and accepted submissions and claims | Historical assignment, eligibility and acceptance facts. |
| `validColdScores`, `validDelayedScores`, dispositions, and starting-band population, acceptance and `validScored` | Historical validity and the original cold score's band. A late exclusion keeps these counts and the corresponding distinct learners. |
| Allocations, instrumentation, legacy Independent audit, and source accounting coverage | Historical assignment, acceptance, instrumentation and source facts. The source purge tally includes later removals across all horizons. |
| Original, linked, accepted and valid replacement counts, and estimate populations | Historical populations, including the assigned starting band, replacement link and recorded instrumentation used for each subset. |
| `comparablePairs`, `checkedClaims`, `failedClaims`, their distinct learners, starting-band `paired`, `withComparableReplacement`, `primaryIncludedPairs`, and each estimate's observed and contributing learner counts | Estimate counts after exclusion. Both weightings and the replacement and instrumentation sensitivity estimates use the permitted scores. |
| `scoredEvidenceExcluded` | Counts historically valid episode pairs and first checks withheld from the primary estimates. |

Canvas-native preparation and Today or session deep-link binding record readiness once a playable route can be discovered. A verified Canvas binding enables its Today pointer in the same transaction. When ordinary Today pointers are off, the pilot listing uses the pilot index partition and its own owner-bound continuation. Canvas due-check discovery also scans a separate bounded range for active pilot delayed checks. Today enrollment records readiness for an existing lesson, and pilot publication supplies it when the enrolled lesson becomes ready later. Delayed work records it when the bound check becomes eligible. A successful grant supplies a missing witness after verifying the prompt and its delivery route, including a Today check whose lesson is still planned. A later verified opening can restore a live route. Earlier loss facts remain available at settlement. Surface deletion is recorded for the check bound to the surface, even if a readiness witness is absent.

The Today opening witness uses the same lesson selection as `getToday`. If an earlier ordinary session occupies the slot and the check has no discoverable Canvas pointer, a later appearance leaves the opening uncovered and an unanswered check settles as `evidence_unavailable`.

Delayed pilot Canvas checks use the assignment's frozen configuration and current entitlement to bind their own session, content, thread and activity. Day 7 and a linked first check can open after deletion of the cold thread. Verify the new surface and readiness witness against the delayed check's own pins.

Canvas and Today prompt delivery require a readiness witness for the current window. The grant records it atomically using the live delivery route. For pilot Canvas, first preparation initializes the approved manifest journal. Apply each subsequent deployed manifest change, including rollback or withdrawal, with the internal `learnV2PilotSpaces:publishCanvasManifest` mutation for each active pilot Void. The command records the change at transaction time. Live delivery and settlement use that authority. An extension applied by the previous cutoff preserves continuous coverage. A later extension restores delivery without erasing the gap. A change effective at `closeAt` affects subsequent delivery windows. Settlement reads at most 64 changes per window and retries an incomplete read before recording a system loss. Today fallback and lesson delivery share the pilot instruction-admission decision. When Canvas instruction is unavailable, verified teaching can proceed without a measurement exposure, and the check remains available for settlement.

| Pilot window | Stored reason | Episode and applicable first-check disposition |
| --- | --- | --- |
| Cancellation before readiness with no independent loss | `abandoned` | `abandoned` |
| Cancellation at readiness with no independent loss | `abandoned` | `abandoned` |
| Ready after opening, then cancellation with no independent loss | `abandoned` | `abandoned` |
| Ready shortly before close, then cancellation with no independent loss | `abandoned` | `abandoned` |
| Ready after opening, then cancellation and independent loss in either order | `evidence_unavailable` | `evidence_unavailable` |
| Canvas-native or Today-bound cancellation followed by deletion of the bound surface before close, including a check without a readiness witness | `evidence_unavailable` | `evidence_unavailable` |
| Canvas-native or Today-bound cold check remains playable through close without a grant or learner action | `missing_cold` | `missing_cold` |
| An otherwise bound Canvas check has no discoverable route before close | `evidence_unavailable` | `evidence_unavailable` |
| An earlier ordinary Today slot hides the check at opening | `evidence_unavailable` | `evidence_unavailable` |
| Canvas serves a witnessed prompt, then its manifest expires before close | `evidence_unavailable` | `evidence_unavailable` |
| Today serves the cold prompt after opening while the linked lesson is still planned, or publication first makes the check discoverable after opening | `evidence_unavailable` | `evidence_unavailable` |
| An ordinary grant exposes an ungranted pilot stimulus and the learner cancels, in either order | `novel_item_unavailable` | `invalid_item_novelty` |
| Ready at opening with continuous playability through close, and no action | `missing_cold` or `missed_window` | `missing_cold` or `abandoned`, respectively |
| Ready after opening or still preparing at close, and no action | `evidence_unavailable` | `evidence_unavailable` |
| Proof withdrawn one millisecond before close | `evidence_unavailable` | `evidence_unavailable` |
| Proof withdrawn at close or one millisecond after close | The outcome established for the closed window | The saved disposition, with withdrawn scores excluded separately |
| Source purged after close | The outcome established for the closed window | The saved disposition, with affected scores excluded separately |

Verify the same stored reason and report disposition when an expired pilot check is terminalized through the response command. If verification is incomplete, the command leaves the check open for due work.

ZIP authorization fingerprints use ordinary rows for collections that exclude pilot content. The ordinary-only content pages use scoped owner indexes before pagination. Personal metadata and response collections follow their disclosure policy. ZIP authorization and data cursors issued before rollout continue on their original owner indexes. New partitioned cursors identify their issuing index. When an authorization cursor is incompatible, the ZIP restarts authorization from the first page before streaming.

Due-work and report viewer-grant pages preserve their continuation while withholding operational rows. Fresh due-work pages select the ordinary partition before pagination. Scoped due work carries its pilot tag from creation. Dispatch and worker callbacks use the tag to check retirement for pilot jobs.

Personal exports check scope on stored rows before applying field projections. Ordinary archive pages withhold pilot teaching content and Canvas activity, including on cursors issued before rollout. Active pilot participation metadata and eligible retained responses follow the personal export disclosure rules. Retirement withholds them immediately. Owner-scoped stimulus hashes remain exportable after retirement.

Pilot lesson and check content receive their scope tag and registry entry in the creation transaction. Earlier pack publications already tagged pilot lessons. Archive pages use a compact owner-scoped registry range when they encounter older untagged check content. The teaching proof inventory selects lesson content by its assessment-purpose partition.

Pilot assessment responses, post-seal practice responses and command receipts receive scope tags on creation. Rejection receipt admission counts receipts created in the preceding minute within the stored pilot or ordinary scope.

Projected response pages carry the native split cursor and page status through projection and any budget continuation. Scoped split cursors resume on the index that issued them.

Plan acceptance and reflow dispatch the initial jobs concurrently, as on `dev`. If an earlier lesson stalls, the workspace may select a later ready lesson for Start. Ordered generation and schedule-order selection are follow-up work. [#641](https://github.com/wescodess/budds/issues/641)

## Pending owner work before collection

The proof does not establish the owner decisions and environment checks below; synthetic approvals authorize none of them.

- Complete [#618](https://github.com/wescodess/budds/issues/618) activation work. Its [first slice](../research/learn-v2-separation-validator.md) verifies both publication orders and first practice before and after scoring reconciliation with the production comparison adapters and synthetic source acceptance. Approve private pack content and T0 acceptance, leakage criteria and held-out miss/abstention targets before enrollment.
- Rebuild [#608](https://github.com/wescodess/budds/issues/608) on the paired proof before response activation. Verify Canvas start and replay against current teaching lineage and cold grant, including source purge, supersession, deleted grants, stale feedback and reflow. The paused draft remains review evidence. [#612](https://github.com/wescodess/budds/pull/612).

- Require the complete deterministic proof, full checks and independent review ledger at the final head. Verify #599 items 1 and 3 before enabling measurement. The #621 implementation covers cross-Void Today capacity accounting and the carried-session handling below.
- Resolve #604 before enabling measurement: provide and validate a reviewed path for catalog creation, per-learner measurement enablement, catalog history completeness and watermark history coverage; fixture attestations do not establish production readiness.
- Resolve #531 before enabling the responses capability for any learner: enforce rejection-receipt expiry through bounded scheduled cleanup.
- Resolve #559 before enabling the responses capability: the approved "check is open" state on every teaching surface, implemented and validated in the UI and at the registered endpoint boundary.
- Resolve #560 before enabling the responses capability: durable `requested_denied` facts when a wrapped teaching mutation is denied, validated through the registered endpoints.
- Resolve #499 before admitting any learner to Canvas (Today/Canvas or Canvas/Canvas): honest state when Canvas scoring is blocked.
- Confirm required learner UI approvals, implementation and integration under #361, #441 and #442 and reporting presentation under #367; verify browser/device journeys separately.
- Preserve and approve the real baseline SHA and protocol under #362 before Phase D reaches participants. Freeze epoch, anchor, timezone, half-open day-7/day-30 windows, replacement policy, cohort, enrollment interval, sample and release boundary; protect follow-up.
- Separately authorize deployment, environment configuration and any required migration/backfill.
- Approve actual flags, Learn/adaptive entitlements and participant enrollment. Defaults remain off. Prospective fixture history establishes no earlier teaching history.
- Approve the pilot manifest, participant reach, provider/scorer inventory, verified observed identities, form/scorer validation, service accounts and required keys through the established private process.
- Today cursors derive their key from `NUXT_BETTER_AUTH_SECRET` with `BETTER_AUTH_SECRET` as fallback. Rotating the effective secret makes in-flight continuations restart, and cursor operations fail closed when both variables are missing.
- Today resumes pre-rollout sort keys and saved-response continuations within the authenticated owner's index ranges. The boundary row may have been deleted. The next page issues an owner-bound continuation when more results remain. Expired or invalid positions restart.
- Provision the verified application principal and scoped viewer grant. The production report approval catalogue remains empty; repository ownership grants no application or raw-input access. Resolve #564 before admitting another viewer.
- Before enabling reports in the target environment, confirm that every `learnMeasurementReportRuns` row has an indexed `approvalDigest`. If any row lacks it, keep reports disabled and retire the affected rows through the approved operations process. Repeat the inventory check before activation.
- Interpret real baseline results only from sealed reports carrying `syntheticEvidence: false` ([#627](https://github.com/wescodess/budds/issues/627)): reports carrying `syntheticEvidence: true` reflect fixture-only or `offline_contract_only` cohort evidence, and older v3 reports omitting `syntheticEvidence` remain provenance-unknown.
- Resolve #628 before relying on report availability: ordinary learner deletions currently revoke whole report runs, so dashboards will often show the uniform unavailable receipt.
- Re-review the documented viewer-grant residuals before granting report access to anyone outside the core team. External viewer grants remain on hold pending that review. [Viewer-grant residuals](../plans/learn-v2-c1-public-api-contract.md#viewer-grant-residuals)
- Separately approve inference spend, quotas and live provider/privacy canaries. This change performs no provider spend, production grant, flag change, deployment or data operation.
- Run approved privacy/export/deletion/revocation canaries in the intended environment. Verify deployed cron timing, receipt retention and production contention separately.
- Run the owner's full verification and beta checks and record independent review at the final PR head before the release decision.

Native limits on these 30-owner collection cohorts and the 20-owner mixed report do not establish the 600-owner/64-MiB maximum under production load. Real cold baseline capture, real day-7 outcomes, real day-30 outcomes and real first-next-check false mastery are separately unproven for Today/Today, Today/Canvas and Canvas/Canvas. Fixture scores, replay, passing checks and later horizons cannot satisfy another flow's or horizon's real-attempt learning exit.

## #621 Today admission and expiry hold

### Rules

1. Rollout flags gate new admission and scoring dispatch. Existing work follows its verified stored authority through rollback and restoration.
2. Ordinary requests use the legacy paths. An addressed authority lookup may add one compact index range and reads zero documents when it finds no stored work.
3. A read model offers an action only when the corresponding command can accept it. Paused Canvas work offers resume and withholds the prompt until a grant exists.
4. A learner miss requires proof of presentation and playability, verified lineage, contiguous coverage, and no interruption before the exclusive window deadline. A close that stays incomplete through the bounded retry horizon records system unavailability.
5. Bounded listings keep their verified rows and return a continuation. `listDueChecks` returns `continueCursor` on partial pages and accepts it as `cursor` on the next call.
6. A verified, addressed refusal or interruption is journaled during the window, including during rollback. An incomplete verification leaves the record open and writes no refusal.

The per-owner ledger has at most eight entries. The due mutation validates one candidate, binds its check, and writes its admission in the same transaction. A single ledger writer handles admission, grant binding, presentation, and release. Saving releases capacity in the acceptance transaction. The opportunity and one terminal opportunity fact retain the disposition. Reflow keeps the bound check and advances its verified plan head in the same transaction, including during rollback. Ordinary teaching storage keeps its existing size rules.

The ledger pins an owner-scoped authority record for each entry. It records the exact family, verified evidence identities and backing documents, plan authority, session and Canvas binding, and entitlements. Source and document withdrawal, family retirement or quarantine, plan replacement, access revocation, and Canvas deletion commit with an authority-change record visible immediately to playability checks. A separate worker latches the first loss on the affected authority. A later restore cannot erase it. Grant validation covers the bound opportunity, assignment, surface, session, Canvas binding, item and projection. A present mismatched grant and a deleted grant both fail playability. Asynchronous purge can finish after capacity is released.

The dedicated minute cron records availability in its own transaction. Native Today and Canvas each have a coverage range. Both use the delivery gates for Learn, responses, admission, delivery, enrollment, the frozen protocol, model delivery settings and the operator pause. Canvas uses the delivery pilot decision for the admitted learner's membership and scoring binding. Consecutive on samples in adjacent minute slots, at most 90 seconds apart, extend a compact range. An off sample, a relevant gate change, or a missing interval breaks that range. Each range starts at its first committed sample. One indexed lookup finds the range for the check's surface and opening time. The observer keeps 35 days of coverage and continues bounded retention during rollback.

Before changing any measurement or delivery configuration, call `learnV2Access.setTodayDeliveryAvailability` with `enabled: false` and confirm that the pause committed. Make the change while delivery is paused. Resume with `enabled: true` after restoring and verifying the delivery gates. The pause closes the availability generation at the committed time. Close requires that generation to cover the deadline, and the minute cron writes the sampled coverage ranges independently.

Activation requires configuration changes to go through this control. A raw off-and-on change wholly between committed samples can escape detection when no addressed attempt commits. The read-only `getToday`, `getCheckPointers`, `listDueChecks`, `getResponseState`, and `getSessionCandidate` routes can observe this residual outage without recording it.

Verified refusals of an addressed start, grant, delivery, help request or presentation acknowledgment leave an owner-scoped interruption in the due queue, including during rollback. Assessment and assessment-state queries use `help_delivery_required` to route the client to their corresponding `Delivery` mutations. Native and Canvas answer refusals record a reason after the check has reached a valid delivery step. An incomplete verification leaves the record open without a refusal or rejection receipt. The rollback dispatcher retires obsolete admission retries so they do not hold report coverage open, and leaves retries for live work pending.

Canvas due-check discovery keeps verified rows when it skips a confirmed broken binding. A scan that reaches the row or transaction limit returns its verified rows with `status: unavailable` and a limit reason.

### Admission and outcome policy

- Pending admissions use earliest close, then opaque reference and opportunity ID. A live offer keeps its slot. Waiters retry in their original window when a slot releases and through the existing durable due queue. Opening rechecks teaching and held-out case exposure.
- The C4 guard reads the same live checks and accounts for cold, retained and other open work in its eight-open allowance. Future checks retain the separate 64-opportunity disclosure guard. The 128 dedicated bindings per plan lineage remain a separate storage limit. A scheduled retained shell can be prepared for a future slot, with its own window and no live delivery authority until admission.
- The default for owner confirmation is 24 hours from the first visible-row acknowledgment through close. A learner miss needs continuous playability throughout that remaining interval. Direct check links supply no presentation evidence. Known scheduler delivery failures retain their existing system-missing code.
- An explicit pre-deadline abandonment cancels the bound session and releases the slot as a learner-initiated abandonment. A Today session can enter `missed` only from the frozen `missed_window` outcome at or after the deadline.
- The report sources distinguish `system_today_never_presented_v1`, `system_today_presented_too_late_v1`, `system_today_authority_lost_v1`, and `system_today_capacity_v1`. Known opening blockers get a specific `system_today_<blocker>_v1` code, such as `system_today_family_quarantined_v1`, ahead of capacity or missing presentation. The canonical close requires verified presentation, reachability, the minimum playable interval, and committed coverage across the whole window for `missed_window`. A gap, off sample, or late first sample produces system loss. Unseen legacy bindings and overflow have no admission authority. A saved answer keeps its existing report disposition.
- Post-deadline terminalization uses the same frozen disposition as the close worker. When verification is incomplete, the final bounded close attempt still verifies the window. If that attempt is also incomplete after retries or the hard horizon, the close records `system_today_unavailable_v1`.
- Keep measurement off until the Today client acknowledgment is wired and verified in a browser. Confirm the proposed interval, native Today activation scope, and the treatment of direct links before freezing the protocol. Recheck capability-off behavior, the current production inventory, full checks and the independent review ledger at the final head.
- Before activation, resolve #635. The Canvas client must keep the submission key on `retryable/verification_incomplete` and retry with bounded backoff.

### Read budgets

The ledger is capped at 16 KiB, each authority record at 144 KiB, each admitted opportunity at 12 KiB and each live delivery grant at 4 KiB. The shared live-list calculation allows 25 documents and 25 indexed or point reads for the ledger, eight authority records, eight opportunity rows and eight grants, totaling 1,296 KiB. Availability adds at most one point read per entry, with reuse when entries share a generation. Additional point reads validate the current exact assignment, family, plan root, session, content and Canvas binding. The shared Canvas integrity check accepts activity records up to 128 KiB and canonical snapshots up to 32,000 code units. Published lesson, folder, document and plan tables keep their existing write contracts.

Discovery, presentation acknowledgment, lesson gating and prompt delivery share the live playability check. It verifies the prompt, scoring spec, and evidence manifest against their pinned digests and checks the actual source and backing-document authority. Canvas also checks the recorded response format and claim references. The check reads no more than 32 claims and 64 evidence rows, with separate byte and count bounds on indexed batches. A read-budget limit withholds the check and defers reconciliation. Expiry requires affirmative proof of playability from the committed window journal for a learner miss.

| Path | Admission work and read ceiling |
| --- | --- |
| Today rows and Canvas pointers | One live inventory with up to eight bounded playability checks and two label reads per binding. Live rows are returned ahead of legacy and saved history. The older Canvas discovery pages have at most four version buckets, three purposes, eight phases, two segments, and nine rows per segment. Discovery stops with byte headroom. Saved discovery uses one page of up to 32 responses with a 512 KiB target. |
| Lesson start and teaching content | One live inventory, up to eight open checks across purposes, and a separate 64 future and waiting check bound. The waiting check lookup uses four indexed ranges and stops with byte headroom. One compact scope per live check preserves Void, folder ancestry and source correlation. Ordinary evidence and plan reads keep their existing domain boundaries. |
| Presentation | One inventory prefix up to the addressed admission revision. The acknowledged page origin is saved for the close decision. |
| Assessment read and grant | One addressed ledger entry, one authority record, one availability generation, the exact binding and at most one attached grant. The playability check uses at most ten indexed case-history probes. |
| Reflow and ordinary Today discovery | Reflow advances the plan head and keeps up to 32 compact ancestor records for legacy discovery. A revision-indexed point lookup protects a revision with active work. Canvas and other addressed readers use the work's own revision reference. Fixed-check discovery combines the per-plan active pin index with the bounded 33-revision legacy scan, up to 128 check rows. Today validates carried authority before counting it toward the 128-candidate limit. The carried scan checks remaining bytes, documents and ranges. |
| Due opening and retry | One opening-time range promotes up to 16 due opportunities per transaction. Once the due range is drained, two deadline-ordered point ranges read one queued and one waiting contender. These reads leave at least 2 MiB of transaction byte headroom. An opening reads at most eight compact reservations and prepares one new candidate with up to 32 claims and 64 evidence rows. When reservations are full, the transaction verifies occupancy or reconciles unavailable slots, and preparation runs on a later wake. Indexed reads of wide evidence and plan rows stop with byte headroom. |
| Save and close | Save checks one live entry and the pinned submission evidence before sealing. Addressed expiry, bulk expiry and due work use the same window journal and deadline. Reconciliation verifies the opportunity owner and assignment before closing. |

With native transaction limits enabled, the eight-admission fixture used 1,598,416 bytes, 284 documents and 373 read ranges. With nineteen plan snapshots of about 920 KB each, `getCheckPointers` used 999,038 bytes, 65 documents and 84 ranges. `attachReadySession` used 1,073,382 bytes, 118 documents and 98 ranges in the same fixture. The reflow proof holds at most 32 ancestor pins, about 4.1 KiB with 64-byte IDs.

The compact metadata ceilings above cover the admission records. The ordinary lesson, historical Canvas receipt, and accepted response recovery paths can add separate reads. The Round 4 fixture below exercises maximum-width ordinary and fixed sessions. Production latency and concurrency require activation proof. A promotion batch schedules its continuation before any opening if more due opportunities remain. This preserves priority across batches and keeps future opportunities out of the deadline lookup.

## #599 item 3 carried sessions

Hub, Mission, and reflow use one compact lineage per Study Plan. Its accepted revision pins include the record revision frozen at application start. Each carried application must match those pins, its Canvas cold-check binding, and current prompt, rubric, and source evidence. Hub excludes broken carries from the session count and next action. When a broken carry prevents teaching disclosure, Mission returns the owned plan and valid session metadata while withholding teaching content. This also applies before submission.

Reflow skips broken carries and leaves their session, opportunity, and report facts untouched. A dependent review may move later than its previously accepted start when reflow places it without its original learning carry. The accepted start continues to set the earliest time on later reflows. Reflow returns `unavailable` with `evidence_unavailable` when a required scan is incomplete or the accepted scheduling snapshot is missing or invalid.

Compact session status changes update the original session's status index in the same transaction. Bulk expiry verifies carried sessions before updating either record. A broken carry stays out of the bulk write set.

Hub uses the compact head for reflowed plans. Mission reads the current accepted revision and latest draft when present. Reflow reads the current accepted revision and checks the newest revision before scheduling. The carry scan and fixed-check discovery share the lineage's revision IDs and record revisions. A carry that passes its content and evidence checks also needs the live historical plan row. Each plan can use up to 33 indexed fixed-check ranges and 128 fixed-check rows under the existing contract.

Carry validation checks room for a maximum-size document before advancing each indexed scan. It rejects a block set above 16 rows or 256 KiB and a claim set above 32 rows or 512 KiB. Registered Hub, Mission and reflow fixtures with matching frozen pins and seventeen 990 KiB blocks or claims each used under 4 MiB of reads per call.

The following registered-endpoint fixtures ran with Convex transaction limits enforced. The Hub fixture includes a healthy carried application in a separate plan.

| Surface | Fixture | Bytes read | Documents | Read ranges |
| --- | --- | ---: | ---: | ---: |
| Hub | 31 plans with 32 revisions and 15 broken carries each | 1,857,628 | 1,179 | 1,731 |
| Mission delivery | 32 revisions and 15 broken carries | 220,951 | 85 | 110 |
| Mission delivery | One unsubmitted carry with a missing Canvas cold-check anchor | 84,159 | 73 | 114 |
| Reflow | 32 revisions with 920 KB scheduler snapshots and 15 broken carries | 2,827,632 | 43 | 63 |

These are fixture measurements. Production contention and arbitrary ordinary payload sizes remain outside this proof. Item 3 stays subject to the final-head checks and independent review before activation.

### Stage A round 3

Fixed checks and carried Canvas sessions keep mutable scheduling and binding fields in `learnSessionStates`. Each record is limited to 2 KiB and points to the existing Study Session ID. The assessment and lineage records retain the frozen digests, evidence pins and surface. Session writers update the compact state in the transaction that makes the change. Hub, Mission, Today, admission, expiry and reflow use these records for inventory reads. For 32 Hub plans at 128 fixed checks each, the compact fixed-session records contribute at most 8 MiB. Per-session content and historical source plan reads have their own bounds.

The compatibility path covers at most four full fixed or carried session reads per transaction. Dev has parent-linked carries, so existing sessions can use that path until a write promotes their state. Expiry and reflow can promote the legacy rows they encounter in the requested plan. A reflow that exhausts its legacy allowance returns `unavailable` and can be retried after that batch has been promoted. Compact records are removed with the owner or the session. Personal export reads the current session state through its original ID.

A plan without compact lineage can resolve up to 32 verified parent links. When a wide history needs more than one transaction, reflow saves the verified portion on the root and returns a recoverable result. Retrying resumes at the next parent. Reflow advances the plan after the proof is complete. Reflow preserves a live carry's source pin until the carry ends. Bulk expiry and addressed expiry can close an overdue carry on a superseded plan and release its pin. An unsubmitted expired application closes without a learner miss. Legacy fixed-check expiry verifies the assignment owner before classifying the flow. Reflow uses the scheduler's validation for stored availability, including overlapping windows.

Response history ranges exclude denied help before applying the 64-exposure bound. A system refusal on a presented check records the first refusal time and reason once the check has started or the prompt grant has been recorded. If the check remains unanswered at close, its disposition is `system_today_response_refused_v1`. The close writer stores the terminal reason once for the original deadline. A later withdrawal can end disclosure while preserving a recorded outcome. If the first close follows a withdrawal that removed proof of deadline reachability, the worker records `system_today_unavailable_v1`.

The native-limit fixture exercises 128 fixed checks, 32 historical revisions, near-990 KiB session and plan documents, and 15 carried applications that pass identity and plan pin validation before failing the rubric digest. It uses 32 countable sessions for the Hub and Mission reads, then exercises reflow at 600 ordinary sessions. The earlier 31-plan Hub inventory and the oversized carried block and claim regressions also remain in the focused suites. These fixtures cover the registered paths with native transaction limits enabled. Deployed contention and production activation remain unverified.

| Registered path and fixture | Bytes read | Documents read | Read ranges |
| --- | ---: | ---: | ---: |
| Hub across 31 deep histories | 1,893,664 | 1,179 | 1,796 |
| Mission delivery with 128 fixed checks | 2,338,174 | 287 | 144 |
| Today with 128 fixed checks and carried applications | 2,318,162 | 257 | 152 |
| Bulk expiry with 128 fixed checks | 2,219,620 | 493 | 329 |
| Compact reflow with 600 ordinary sessions and 32 ancestors | 3,435,252 | 740 | 51 |
| First compatibility reflow through a wide parent-linked history | 14,216,863 | 23 | 26 |

### Stage A round 4

The merge includes #616 at `c9af82ac` and #630. The report access, revocation and export paths use the changes from `dev` alongside the Today ledger and carried-session authority.

Hub, Mission, Today, Canvas attachment, carry reads, admission, expiry and reflow share the native transaction read meter. The guard checks bytes, documents and index ranges before each point read or bounded batch. When a batch can exceed the remaining allowance, it advances one row at a time. The guard leaves at least 1 MiB and one document and index range available. Query results signal an incomplete inventory when the guard stops a scan. A mutation returns its unavailable result after Convex rolls back any writes from that operation. Expiry retries a close if it lacks read capacity to verify the deadline state.

The legacy allowance stays at four full documents. Hub reserves two for carry discovery across its plan list. A verified carry can still select `mastery`. If inventory is incomplete and no verified session is in progress, Hub uses `needs_attention` and omits a scheduling estimate. Mission can return the available metadata with `plan.incomplete: true`. A foreign opportunity or assignment cannot enter Today ranking through an inconsistent session link.

The registered fixture uses 600 ordinary sessions, including 599 near 990 KiB, 128 fixed sessions, 32 historical revisions and 15 deliberately broken carries. The original documents for the seeded fixed sessions and historical revisions reach approximately 990 KiB. Whole-inventory paths return recoverable results when they reach the transaction budget. Addressed reads and replays can still complete. The preparation and admission controls include fifteen wide point reads in the parent transaction. This verifies that the guard shares those reads with the registered mutations.

| Registered path | Bytes read | Documents read | Read ranges |
| --- | ---: | ---: | ---: |
| Hub | 15,218,833 | 22 | 10 |
| Mission | 15,338,376 | 67 | 57 |
| Mission delivery | 15,352,023 | 73 | 63 |
| Current Mission | 15,339,014 | 69 | 59 |
| Current Mission delivery | 15,352,661 | 75 | 65 |
| Today | 14,200,531 | 16 | 10 |
| Today pointers | 2,100,669 | 42 | 67 |
| Carry candidate | 2,059,071 | 37 | 29 |
| Carry content and delivery, each | 1,100,820 | 36 | 38 |
| Canvas read and delivery, each | 2,093,683 | 40 | 40 |
| Canvas start | 2,061,594 | 38 | 31 |
| Canvas attachment | 2,081,869 | 41 | 39 |
| Canvas attachment with a two-document limit | 251 | 1 | 2 |
| Canvas discovery | 44,980 | 18 | 5 |
| Assessment state | 1,034,845 | 13 | 15 |
| Study start, Canvas preparation, assessment grant, presentation, and due work, each with prior reads | 15,213,665 | 15 | 15 |
| Addressed expiry | 2,044,653 | 11 | 11 |
| Bulk expiry | 15,219,037 | 20 | 10 |
| Reflow | 15,220,212 | 21 | 12 |

The measurements use Convex test limits of 16 MiB, 32,000 documents and 4,096 index ranges. Production contention and activation remain unverified.

### Stage A round 5

An incomplete read defers admission, expiry and due-work coverage. A budget-limited open attempt leaves the candidate and its facts pending. Only verified occupancy can record a capacity wait. A close requires the saved acknowledgment and a verified inventory prefix through the addressed check at the deadline before it can record a learner miss. The close worker retries incomplete verification and retains the terminal disposition once recorded.

Entitlement and source changes commit their journals and admission-scoped interruption records in the existing due queue. Playability checks read the pending interruption through the admission authority index. The worker transfers the interruption time onto the authority record before removing the pending entry, so a blocked delivery retains its interruption even when the delivery transaction rolls back. Report coverage waits for work that may still affect the source.

Today returns verified admissions with `admittedChecksContinuation`, and Canvas resumes those admissions through its existing opaque pointer cursor. Hub retains verified items with its unavailable status. Mission retains projected plan metadata with `plan.incomplete`. Conversation-scoped help walks messages under the shared native meter and returns its existing recoverable disclosure denial if the scope remains unresolved. Responses-off Today enters the legacy projection before the new read guard.

The registered regressions enforce native Convex limits for new admission after prior reads, partial Today and Canvas pages, close retries, entitlement revocation, conversation-scoped help, and responses-off parity at the legacy byte boundary. Client rendering and acknowledgment of a second admission page remain part of the #621 activation hold.

| Round 5 registered path | Bytes read | Documents read | Read ranges |
| --- | ---: | ---: | ---: |
| New admission attempt after 14 wide prior reads | 14,216,928 | 22 | 24 |
| Partial Today page with wide pinned plans | 2,092,682 | 55 | 64 |
| Entitlement revocation after 15 wide prior reads | 15,211,531 | 17 | 17 |
| Help admission with 17 wide messages | 15,214,051 | 17 | 7 |
| Responses-off Today with 16 wide ordinary sessions | 16,259,032 | 129 | 140 |

### Stage A round 6

Canvas and native Today submission keep incomplete authority checks retryable using the original submission key. The response savepoint rolls back any receipt or refusal writes. Item evidence, prior cases and exposure history, and dedicated-check capacity carry the same incomplete result through enrollment, Canvas preparation, and retained-review binding. A confirmed refusal still requires a presented check and a valid delivery step.

Authority writers journal compact owner-scoped events in their own transaction. The existing minute dispatcher leases up to 16 rows per page and uses one job for that page's authority and admission retry work. Folder deletion schedules exactly 1,000 jobs with responses on and off in the 333-folder test. Pending revocations use the saved admission after a capability rollback, preserve the reason on the opportunity and report fact, and release the slot in the closing transaction.

The close worker attempts verification again after four incomplete attempts or at 24 hours past the deadline. A complete observation determines the outcome. If that attempt is incomplete, the worker records the exhausted verification in queue metadata and closes as `system_today_unavailable_v1` in a fresh transaction.

Responses-off Hub, Mission and Today use the legacy projection ahead of the shared read guard. The native-limit fixtures compare all three surfaces, including current Mission and both Mission delivery endpoints, with output captured at `dev` head `fd9e49f9` using sixteen 990-KiB sessions. Canvas pointer cursors retain up to eight already-returned admissions through subsequent pages so that a check saved between pages appears once per traversal.

### Stage A round 7

The due dispatcher retains a deadline job for each stored admission and processes those jobs during rollback. Manual expiry uses the same stored admission and frozen close disposition. A check admitted after resumption can still be played. An unanswered check whose window crossed the observed interruption closes as system loss. Void and account deletion release each admission when they remove its opportunity. Folder cleanup uses the Void transition, and document withdrawal journals authority loss for affected admissions.

The native-limit opening fixture fills all eight slots with maximum published families. Each family has three reserves, 32 claims with two support links each, and 64 backing documents. Across the eight opening transactions, the highest readings were 420,341 bytes, 637 documents and 494 read ranges. Help scan bounds for conversation rows, references, sources and folder depth use the same write-free incomplete result as the byte bound.

### Stage A round 8

The ninth maximum family can resume occupancy verification from a stored cursor. The due worker rechecks the ledger, opportunity and authority revisions and pending journal entries before reusing the verified prefix. Only a complete verification can record a capacity wait. Stored Today deadlines remain eligible during rollback from the scheduled state onward.

Rule 1 bounds deferred close-out. The worker verifies again after four incomplete attempts or at 24 hours past the deadline. If verification still cannot complete, a fresh transaction closes as system-side `system_today_unavailable_v1`. This fallback cannot produce a learner miss.

### Stage A rounds 9 and 10

Canvas coverage requires a manifest and rollout pin. An admission created before that pin was recorded lacks proof for a learner miss. The same gate pin invalidates a saved occupancy prefix when the Canvas configuration changes. Per-learner Learn and Canvas entitlement losses are journaled against the affected admission. A journal entry for an unrelated document leaves coverage and delivery available.

Each row in the 16-item due-work dispatch page gets an independent transaction and its own lease. The close edge is stored when a legacy opportunity first enters the Today queue, so rollback still closes it. Stored admissions use the ledger outcome during rollback. Addressed and bulk expiry use ordinary session rules for dedicated sessions without a stored admission.

Account and Void cleanup commit a bounded prefix of legacy check deletions. The existing continuation resumes with the remaining opportunities. Folder cleanup uses the same Void path. Void due-work retirement preserves a verified outcome in a bounded step and can continue cleanup when that evaluation is incomplete. Document deletion queues authority work only for affected reservations.

With responses off, Today uses the original session index. The sixteen 990-KiB session fixture matches `dev` head `24532072` on both output and reads (16,259,032 bytes, 129 documents and 135 index ranges).

### Stage A rounds 11 and 12

Today discovery, start, grant and delivery share the delivery gate evaluated by the coverage observer. It includes the frozen protocol, Learn and admission capabilities, the operator availability control, the configured model delivery settings and the applicable Canvas pilot gates. Canvas coverage and resumable occupancy checks use the admitted learner's allowlist membership and scoring binding. An allowlist update for another learner leaves that evidence valid.

An owned, presented check interrupted during a valid start, grant or delivery records one durable event. The public adapter commits the event after the bounded operation rolls back. The scheduled due-work processor settles it in a separate transaction. Close checks both pending and settled events. Delivery queries use the existing delivery-mutation handoff when they detect a gate outage. Unobserved configuration changes still require the availability control before rollout.

Window close uses the verified presentation, coverage through the deadline, and timestamped authority changes. An interruption inside the window produces system loss. A later entitlement or source revocation can stop disclosure while the verified deadline outcome remains fixed. A coverage gap closes as `system_today_authority_lost_v1` even if an entitlement revocation lands before the worker runs. Close retries incomplete verification and resolves as system unavailable after the bounded retry horizon.

During rollback, Today, Hub and Mission resolve compact state only for marked sessions. Mission returns a verified session prefix with `plan.incomplete: true` when the ordinary scan reaches the read budget. Document and folder deletion use the owner watermark already read for report revocation. Void cleanup reads authority rows only when the Void has held an admission. Account deletion removes compact state alongside its session and drains Today records with the marked owner watermark.

- **Disabled due sweep exception.** With all measurement capabilities off, each minute checks one compact range. The ticks alternate between the rollback queue and overdue, unconverted granted checks, which may predate the queue. An empty probe reads zero documents and bytes, writes nothing, and schedules nothing. Stored work continues to settle during rollback and can wait one additional cron tick.
- **Disabled coverage observer.** With all measurement capabilities off, each scheduled invocation makes zero database reads and writes. A missed scheduled sample leaves a coverage gap. Operator pauses and recorded delivery interruptions still enter the window evidence. The observer resumes bounded retention cleanup when a capability returns.
- **Pre-upgrade reflow exception.** Auto-accepted under the owner's 2026-12-01 standing instruction. A pre-upgrade plan with Canvas entitlement history, a carry marker, or a stored assessment reference checks one indexed range for its first conversion page, scoped to the owner, Void and plan. An inherited in-progress slot with preserved session references also qualifies for the lookup. The range selects unpinned, session-bound work in live phases, including granted cold and delayed checks. Only verified measurement work records a conversion marker. An empty range costs zero documents, bytes, writes or scheduled functions and can recur on later reflows. Three ordinary reflows with captured Canvas history each use ten ranges against nine on `dev`. The ordinary accept → start → reflow → reflow sequence matches `dev` on stored writes and scheduling, using nine ranges on the first call and ten on the second.

During rollback, scoped help admission and delivery check the stored owner marker before reading the Today ledger. With an unmarked owner, both commands match `dev` on consecutive calls with two ranges and zero documents, bytes, writes or scheduled work.

| Ordinary deletion fixture | Documents read | Index ranges | Scheduled functions |
| --- | ---: | ---: | ---: |
| Document | 4 | 4 | 2 |
| Folder | 4 | 8 | 6 |
| Void cleanup | 41 | 376 | 10 |
| Account initiation and Learn cleanup | 42 | 781 | 16 |

Both response settings match `dev` head `24532072` on these counts. The sixteen-session fixture also matches the exact read counts and outputs for Today, Hub, both Mission queries and both Mission delivery endpoints.

| Wide ordinary and fixed session fixture | Bytes read | Documents read | Index ranges |
| --- | ---: | ---: | ---: |
| Hub | 14,204,588 | 21 | 10 |
| Mission | 14,324,670 | 67 | 59 |
| Mission delivery | 14,338,317 | 73 | 65 |
| Current Mission | 14,325,308 | 69 | 61 |
| Current Mission delivery | 14,338,955 | 75 | 67 |

### Stage A round 18

Addressed expiry, bulk expiry and the deadline worker use the same close decision for a stored Today admission. `missed_window` requires a verified presentation with the minimum interval, the exact playable activity and its granted or startable binding, affirmative stored plan lineage, continuous committed coverage, and an interruption-free window. The decision checks lineage even when a revocation arrives after the deadline. An accepted report for the pinned Canvas activity records an interruption before or after start. A broken instructional carry stays unchanged when addressed or bulk expiry cannot prove its binding.

When a native check is ready and the ordinary plan exceeds 128 candidates, `getToday` keeps the ready check and returns `reason: today_plan_capacity` and `planRoute: /app/learn?legacy=v2`. If the plan scan is incomplete, it keeps the check and returns `planIncomplete: true`. The client can render the check and plan fallback together when capacity is verified.

Ordinary commands use the owner, Void, document, session or opportunity authority already resolved on the path to skip rollback lookups. The admission writer sets the owner and backing-document markers for newly opened checks. Rollback reindexing checks the stored document marker, records an interruption for a marked document, and retains the timestamp on its status update. Initial uploads use their original single document write.

### Stage A round 19

An admission retains a digest of the verified evidence pins and dependency set. Source withdrawal and Void archival journal their effective time before cleanup. Close can use the digest after a post-deadline withdrawal removes the original evidence. A reflow after the deadline retains the check's earlier lineage head, including when the revocation worker has already applied an entitlement change. Close still verifies the owned origin and cutoff plan pins, presentation, coverage, and the absence of an in-window interruption. Physical purge and access revocation run immediately.

An in-progress Canvas application retains its verified carry through a rollback reflow before any delayed admission opens. Rollback also retains a recorded opening fault for a stored scheduled or queued check, which closes as `system_due_work_late`.

For a response containing a ready native check in `admittedChecks`, `getToday` can also set the following fields.

| Field | When it is present |
| --- | --- |
| `reason: today_plan_capacity` and `planRoute: /app/learn?legacy=v2` | The verified count exceeds 128 ordinary plan candidates. Keep the admitted check visible alongside the plan route. |
| `planIncomplete: true` | The plan scan stopped before the count was known. Keep the admitted check visible. The capacity reason and route are omitted. |
| `admittedChecksContinuation` | Admission verification itself has more work. Pass this value as `admissionCursor` to continue the admitted checks. |

### Stage A round 20

The deadline finalizer uses the append-only window journal for each admission. Opening records the verified binding, evidence and lineage digests. Presentation and verified lineage changes add checkpoints. Authority changes, delivery interruptions and response refusals retain their effective times. Availability generations and committed gate samples are shared by the matching surface and subject. The close reads the last sample strictly before the deadline and requires coverage from opening, with the final sample within one minute of the deadline. An eligible interruption or off sample during the window takes precedence over coverage. Samples and authority changes at or after the deadline leave the window evidence intact. Account and Void erasure delete their private admission journal records.

During rollback, an indexed document with the stored Today authority marker records its transition into indexing. The record preserves the interruption through later document changes. Initial uploads write their ordinary document status and create no journal record. The bounded close retry still resolves persistent verification failure as system unavailable.

Verified reflow carries preserve the original scored content and assessment binding for native and Canvas applications, including legacy Canvas carries that use parent-revision lineage. An ended Canvas application is left out of the successor plan.

- **Activation hold [#640](https://github.com/wescodess/budds/issues/640).** The Today page must render `planRoute` and `planIncomplete` alongside a ready native check before activation. Learners can already open the ready check.

### Stage A round 21

The response window and its journal use the same exclusive cutoff at `closeAt`. A pause or other interruption at that instant has the same outcome in either order with the close worker. Unopened checks also use evidence from before the deadline, including observed outages and recorded opening faults.

Journal appends are idempotent per event key. A delivery interruption and its first pending work record are created in one transaction. A retry keeps the original effective time and leaves that entry intact. Coverage samples, availability ends and dependency observations are pruned in bounded batches during rollback.

Rollback reflow preserves the original content of live started work, including retained transfer, existing carries, and native and Canvas applications. Stored admissions and work pins identify measurement lineage during rollback. The first eligible reflow converts verified pre-upgrade session applications into plan pins and records the conversion on the plan. This includes applications on the head and on ancestors. Conversion verifies the original revision, activity and evidence binding, and the preserved session reference when the application has a saved carry destination. A read limit commits the bounded cursor and verified progress so the next call can continue. The scan stays within the addressed Void and plan.

The rollback regression matrix derives its assessment purposes and session placements from the schema validators. Every plan-bound case starts, attempts reflow during rollback, restores delivery and submits through registered functions. The calibration case verifies its separate planless scope.

### Stage A round 22

Bound sessions and assessments retain their original Study Plan revision through rollback reflow. The compact owner-bound work pin records the accepted plan revision and record revision plus the associated session, opportunity or Canvas thread. Reflow advances the head. An indexed lookup protects a referenced revision independently of the rolling 32-revision legacy discovery cache. Existing owned carries can acquire a pin when their original binding is verified. Unmeasured legacy sessions use their saved session and content revision references.

A live Today admission also reserves its origin in the 32-revision lineage. Reflow returns `unavailable` before changing the head or session state if the next revision would evict that origin. The same rule applies during responses, delivery or enrollment rollback. The learner can still submit on the original admission and retry reflow after the slot is released.

Ending a thread releases only the session pin owned by that thread. An assessment retains its pin through scoring and releases it when feedback is published or the assessment reaches a terminal transition, including close or expiry. Feedback resolves the original assessment and instructional publication, with current ownership and source authorization. A released reference can still establish the provenance of authorized historical feedback. Void and account deletion remove the pin with its owning record.

Opening work only counts as processed if it finished before the check's exclusive deadline. The close reason is the same when opening work dispatched in the window runs at the deadline before or after close.

The off-state parity corpus replays registered mutations captured at `dev` head `24532072`, including plan previews, successive reflow and expiry, Today starts, Canvas attachment and submission, assistance, account deletion and source purge. Each measured continuation starts from the captured pre-upgrade state. On `dev`, the second ordinary reflow with preserved work uses nine index ranges, nine documents and one scheduled job.

### Pinned measurement work defers reflow

This provisional policy, auto-accepted under the owner's 2026-12-01 standing instruction, supersedes the live-work reflow behavior above. `reflowFutureIncomplete` returns `{ status: 'unavailable', reasonCode: 'live_measurement_work' }` while the Void has an unreleased measurement pin. The command leaves the original revision, scheduled intervals and work intact. It writes no receipt and schedules no work. The learner can continue on the same plan and retry the same request after release.

The Void-scoped pin index covers active admissions, fixed checks in their playable window, started measurement applications and sealed work awaiting scoring or feedback. Pre-window delayed checks keep a historical plan reference and acquire an active pin when their binding opens. Addressed and bulk expiry use stored ownership during rollback, including work on an older revision. Today expiry still uses the window journal to decide the outcome.

New pins have a release deadline 24 hours after the work's window or session end. For a session without an end time, the grace period starts when the assessment opens. The existing minute sweep inspects the owner-bound pin through the due queue, including during rollback. It releases completed work, permanently unavailable work and pins past their deadline. A terminal scheduler receipt allows reclaim at the deadline, even when dispatch has the same timestamp and the lease is still outstanding. A stale worker's generation can no longer release that pin. Ending a Canvas thread closes an unanswered assessment on the next due sweep. A sealed answer keeps its pin while it can still be scored and receive feedback, through at most the grace period. Releasing a sealed pin preserves the original assessment and response and leaves the released reference available for authorized historical reads.

The pin writer requires an enabled learner catalog and current delivery, response and enrollment capabilities. Legacy enrollment can still record its assignment and cold opportunity during rollback. The pin and its due-work entry are written atomically. Retirement during account or Void deletion releases the verified pin when it removes the maintenance entry. Maintenance entries do not affect report watermarks. The deployed pre-upgrade code has no work-pin rows and the measurement capabilities ship off, so this change requires no backfill. Ordinary session start, including with responses enabled for a learner without measurement authority, creates neither a pin nor a maintenance entry.

Revoking the stored Canvas entitlement closes unanswered current measurement work as system loss during the sweep. A sealed answer keeps its pin and can score when access returns. Existing source and Learn access checks still apply.

Reflow schedules ordinary work after all active pins release. Converted carries use the original revision and the same release deadline as other pins. Temporary Canvas revocation pauses delivery and preserves a converted carry until its deadline or a terminal transition. The parity corpus measures successive ordinary reflows from the state each call writes, including empty legacy carry scans.

Starting, delivering a prompt for, requesting assistance in, or submitting to a superseded session requires a verified measurement pin or carry binding. Legacy fixed checks retain their verified measurement lineage. After an ordinary Study session starts and its plan reflows during rollback, assistance is rejected with the same reads and zero writes as `dev`. Ordinary mastery submissions use the existing scoring reservation to detect an owned Today admission. A legacy replay still calls only that reservation.

Canvas leave can pause a thread even when its session is stale. With responses enabled, resume validates the live Void, source folder, blueprint and current plan or verified work authority before changing the thread. An archived Void returns `lifecycle_unavailable`. A paused Canvas with a delivered, unanswered check returns `status: 'paused'` with its existing prompt and no submit action. Resume restores submission against the same assessment and grant. Pausing an open Today window records an interruption so the window cannot count as continuously answerable. The due sweep checks the stored thread and activity binding, closes unavailable unanswered work as system loss, and releases the pin. Ordinary leave and resume retain the `dev` results and read counts during rollback.

The conversion regressions restore native Today applications, delayed Today checks and cold Canvas checks captured on `dev` before plan work pins existed. They exercise registered reflow with responses enabled and during rollback, then submit against the original binding. An already granted legacy check continues through its original delivery path. A legacy Today check without deadline coverage closes as system loss. Assignments captured before the default presentation policy was included in the digest can still verify against that same implicit policy. New Today journal entries pin the presentation policy in the protocol digest.

The compatibility scoring gate uses the owner record already read by access verification to detect Today admissions. With responses off, consecutive ordinary Canvas denials match `dev` after either Learn or Canvas entitlement is revoked. Learn revocation uses six index ranges and three documents per call. Canvas revocation uses eight ranges and five documents. A Learn runtime shutdown uses zero reads on the ordinary denial path. The compatibility actions accept an explicit `assessmentOpportunityId` for stored Today work during shutdown and verify its owner, window and binding before recording an interruption.

Session starts and pre-seal assistance advance the session and its active assessment binding together. A sealed application keeps its acceptance revision through scoring. During rollback a pinned application still requires sealed scoring, and fresh session assistance waits for post-seal teaching once an answer is sealed. Today, the session candidate and Canvas hand off the accepted record revision from verified historical work.

Reflow defers verified live assessment work before building the scheduling input. The remaining input uses ordinary sessions and completed instructional history. Reflow excludes ended unanswered work from preservation and occupied intervals. If excluding a session removes the learning anchor from a dependent review, reflow retains the review's accepted calendar day.

During rollback, verified stored work retains its assessment and plan authority. Releasing a plan pin permits reflow and leaves the pin reference and sealed answer intact. Legacy scoring excludes work with a verified assessment pin, including a released pin, or an existing sealed answer. The sealed scorer continues to honor its dispatch and disclosure gates. Resume validates the live Void for stored Canvas work in every rollout state.

Conversion verifies prepared legacy cold Canvas checks against their original item, activity and null grant reference. A converted delayed Today check retains a rollback close edge and uses the Today window finalizer. Legacy windows without coverage close as system loss. Paused Canvas checks stay out of the ready admission, pointer and due lists. The addressed Canvas reports `paused` and `resume_thread` before and after the first grant. A pre-grant projection withholds the prompt and response specification.

Opening and releasing a Today admission update the owner's bounded active references in the ledger transaction. Refusal handling requires an exact active session or thread reference from an existing read, or an explicit assessment address. A missing owner observation does not trigger another lookup. The stored ledger and work binding verify the refusal. The Canvas client sends the bound assessment ID with start and submission. Today and session deep links pass the verified admission ID to Study, and Study retains the ID returned by the start grant for delivery, assistance and response requests. The operator pause procedure remains required before configuration changes.

Ordinary assistance and native scoring denials after Learn revocation match `dev` at one document and two ranges. Canvas staging uses two documents and four ranges. Compatibility Canvas scoring uses three documents and six ranges across its access and fallback calls. These costs hold for ordinary work on accounts with a historical Today marker or an unrelated released pin. The historical marker adds 20 bytes per already-required owner read. The shutdown parity suite enumerates public Canvas, Today, Study and Journey query and mutation registrations. The 21 routes shared with `dev` use zero database reads, writes and scheduled jobs on ordinary requests. The presentation route requires an assessment ID and checks two empty ranges when that assessment has no ledger entry.

Stored-work resolution verifies unconverted bindings, active and released pins, and saved submissions independently of rollout flags. Addressed expiry, bulk expiry and due work close stored fixed checks through the assessment finalizer. An ungranted cold check closes as `missing_cold` and cancels its session. A granted pre-upgrade Today check can close without a reflow or a pre-existing due-work entry. Its missing window proof makes the disposition system-side. Canvas resume checks the live Void for verified legacy bindings, and saved Canvas receipts, Today pointers and committed scoring replays remain available during rollback subject to owner and evidence checks.

The stored-work tests cover eight states under enabled, disabled and restored rollout flags. The off-state corpus calls each of 22 public Canvas, Today, Study and Journey registrations twice under capability off, Learn shutdown, historical admission and released-pin conditions. The 21 shared routes use captured `dev` outcomes and transaction counts. An owner with a Canvas history marker can incur one empty saved-history range in either Today query. With responses, delivery and enrollment enabled, the ordinary pending Today fixture uses 2,413 bytes, eight documents and 23 ranges on both calls. The `dev` capture uses 2,889 bytes, ten documents and 28 ranges.

The repository-wide parity inventory discovers public Convex, Convex HTTP and Nitro registrations. It compares source and table fingerprints against `dev` at `89c4fee7` and traces changed modules and tables to their registered callers. Each of the 417 affected routes that exist on `dev` executes with measurement off. The fixture pins the response, bytes, documents, ranges, field-level persisted changes, and scheduled jobs with arguments. The documented empty compact range is the only read allowance. The HTTP coverage includes an authenticated personal export with Study sessions, an authenticated account deletion through its Learn cleanup batches, and the test-only caller of the registered authentication route. Calendar projection has a successful registered case.

Three public registrations are absent from the captured `dev` registry. For ordinary work, the parity gate pins their exact data-free disabled or unavailable responses and read costs, and requires zero writes and zero scheduled jobs. Both assessment delivery routes read zero documents and three ranges. Today presentation reads 188 bytes, one document and four ranges. Sentinels reject dispositions that reach changed code, missing executed cases, missing PR-only disabled cases, changed document fields at equal write counts, and partial goldens. The ordinary accept, start and two-reflow chain also compares persisted writes against `dev` at `640baa23`.

With scoring off, reservation exits before reading. The existing ownership query rejects a deleted submission with `Learn access denied`. The off-state corpus verifies the result and both transactions against `dev` at `89c4fee7`. An owned submission with a committed attempt can still replay through the scoring evidence checks.

Pull request CI runs Today Pointers and Post-Seal Transitions in separate 45-minute jobs. The workflow's `CI gate` requires both jobs to pass. Today Pointers uses three disjoint test runs with fresh workers. Both jobs and the general unit job use a 30-second default test timeout and publish their suite durations. The quality job runs both typechecks, and the beta gate retains the other Learn unit and component suites.
