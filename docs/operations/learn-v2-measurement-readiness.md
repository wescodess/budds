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

The provisional initial lesson dispatch change addresses a Start race present on `dev`. The transaction settling the first job queues the second, so the first lesson normally becomes ready before generation of the second begins. Each successful generation matches pinned `dev` at 58 document reads, 58 index ranges and 20 writes, including the second lease at 11 reads, 12 ranges and one write. Plan acceptance adds one read and one write to link the initial jobs. When the second job has already started, the five-minute fallback adds one invocation and one transaction. It returns `superseded` after one document read, one index range and zero writes. The complete successful workflow, including acceptance and the fallback, uses 137 document reads, 134 index ranges and 52 writes. Pinned `dev` uses 135, 133 and 51 respectively.

If the first job is still stalled at five minutes, the fallback can make the second lesson ready first. Reflow also queues replacement generation jobs concurrently, so the workspace can select a later ready lesson for Start after reflow. Schedule-order selection with the existing preparing state is tracked separately. [#641](https://github.com/wescodess/budds/issues/641)

## Pending owner work before collection

The proof does not establish the owner decisions and environment checks below; synthetic approvals authorize none of them.

- Complete [#618](https://github.com/wescodess/budds/issues/618) activation work. Its [first slice](../research/learn-v2-separation-validator.md) verifies both publication orders and first practice before and after scoring reconciliation with the production comparison adapters and synthetic source acceptance. Approve private pack content and T0 acceptance, leakage criteria and held-out miss/abstention targets before enrollment.
- Rebuild [#608](https://github.com/wescodess/budds/issues/608) on the paired proof before response activation. Verify Canvas start and replay against current teaching lineage and cold grant, including source purge, supersession, deleted grants, stale feedback and reflow. The paused draft remains review evidence. [#612](https://github.com/wescodess/budds/pull/612).

- Require the complete deterministic proof, full checks and independent review ledger at the final head. Resolve #599 items 1 and 3 before enabling measurement: cross-Void Today capacity accounting and carried-row read resilience.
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
- Resolve #627 before interpreting real baseline results: until reports carry a source-provenance marker, a dashboard cannot tell synthetic evidence from real evidence, so real baseline results stay uninterpretable.
- Resolve #628 before relying on report availability: ordinary learner deletions currently revoke whole report runs, so dashboards will often show the uniform unavailable receipt.
- Re-review the documented viewer-grant residuals before granting report access to anyone outside the core team. External viewer grants remain on hold pending that review. [Viewer-grant residuals](../plans/learn-v2-c1-public-api-contract.md#viewer-grant-residuals)
- Separately approve inference spend, quotas and live provider/privacy canaries. This change performs no provider spend, production grant, flag change, deployment or data operation.
- Run approved privacy/export/deletion/revocation canaries in the intended environment. Verify deployed cron timing, receipt retention and production contention separately.
- Run the owner's full verification and beta checks and record independent review at the final PR head before the release decision.

Native limits on these 30-owner collection cohorts and the 20-owner mixed report do not establish the 600-owner/64-MiB maximum under production load. Real cold baseline capture, real day-7 outcomes, real day-30 outcomes and real first-next-check false mastery are separately unproven for Today/Today, Today/Canvas and Canvas/Canvas. Fixture scores, replay, passing checks and later horizons cannot satisfy another flow's or horizon's real-attempt learning exit.
