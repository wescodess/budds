# Learn V2 separation validator

The first slice of [#618](https://github.com/wescodess/budds/issues/618) adds deterministic separation for one frozen equal-groups pack. Learners can study the multiplication rule while the check still requires them to apply it to a distinct case. The validator runs on the server with zero external calls. A later model may flag a suspicious public or synthetic comparison for review. Approval requires deterministic evidence.

## Pack and comparison

The pack has disjoint teaching and check seeds, canonical entities and versioned renderers. The three core forms cover cold, day 7 and day 30 through the existing allocation. An optional fourth form is a reserve. The numeric key is a recomputed integer with the fixed `items` unit and zero absolute and relative tolerance. Each check must reproduce its prompt, stimulus, response spec, private key, reference solution, addition trace and supported claims. The separate bounded-rubric renderer exercises a lost scoring response in tests.

The two adapters share one policy with pinned pack, renderer, extractor and threshold versions. The teaching projection includes the whole ten-block session, rubric, claims and accepted source excerpt. It covers all block text, including worked examples, practice, hints and independent application. The supported single-question Quiz projection includes the heading, question, answer, options, explanations, corrections, grading criteria and any displayed citation text. Source-backed Quiz and other artifact formats abstain in this slice. Post-seal copy and citation references must match the same admitted block and live source. Restricted lineage denies publication.

The policy checks normalized exact collisions, sorted factor pairs, repeated addition and exposed check totals. It combines the whole teaching inventory so that hints split across blocks cannot clear the gate individually. For this narrow pack, any teaching occurrence of a check total, or both check operands anywhere in the inventory, blocks approval. Renderer drift, missing or extra source coverage, unresolved origins and unsupported input yield `unknown`. Outside the checked forms, prose similarity and arbitrary rewording have no positive authority.

The stored acceptance is synthetic. The evidence reader admits the pack only in the test runtime, with the fixture's owner-scoped accepted snapshot, exact excerpt, content hash, current revision, granted rights and clear conflict state. The repository contains the sample forms for reproducibility. Production content acceptance, private form publication and held-out thresholds require owner approval.

## Pilot surface allowlist

An Equal Groups reservation applies the allowlist to the owner, including surfaces reached from another folder, a copied artifact or a share of the owner's content. Active measurement delivery inherits the reservation. An indexed lookup recognizes the pack renderer, including on retired items. Either stored case reservation marker keeps the fence in place. Metadata on empty Quizzes or unversioned Flashcard rooms and unproved grading prose are withheld from prospective measurement owners before reservation as well. New generated teaching operations and artifact kinds default to withheld. The C4 read inventory and the artifact schema are checked against the allowlist in tests.

| Surface | Disposition | Learner projection |
| --- | --- | --- |
| `quiz` | covered | Supported standalone Quiz title, description, language, difficulty, question, options, answer, explanation, corrections and citation labels. A current question publication and exact pair proof for every reserved item are required. Source-backed and non-canonical Quizzes abstain. |
| `lesson` | covered | The admitted session revision, including lesson blocks, worked examples, hints, practice, independent application, rubric and claims. Direct lesson reads and assistance require current lineages and exact pair proofs for the reserved inventory. |
| `post_seal_teaching` | covered | Deterministic feedback, lesson, practice and help from the proof-bound session revision. Delivery also checks current response and source authority. |
| `post_seal_citation` | covered | The proof-bound citation label and exact accepted source excerpt and locator, with live source authority at lookup. |
| `empty_quiz` | withheld | Title, description and other metadata are absent from lists, reads and delivery until there is a published question to bind them. |
| `quiz_model` | withheld | Free-form Quiz model metadata and other unproved provider metadata are excluded from the Quiz projection. |
| `quiz_grading_prose` | withheld | Generated grading prose and legacy answer feedback are withheld. The grade, status, score and learner's answer remain available. |
| `quiz_snapshot` | withheld | Quiz result history uses the current admitted question projection. Historic snapshot text and the legacy evaluator snapshot reads are withheld. |
| `source_review` | withheld | Unbound titles, locators, excerpts and source previews are withheld. The source-status reads can retain their metadata. |
| `blueprint_map` | withheld | Generated milestone and objective copy, including Today objective labels, is withheld. Schedule and check metadata stay available. |
| `flashcards` | withheld | Rooms, decks, version metadata, cards and copied review text have no pack renderer. |
| `audio_overview` | withheld | Generated overview titles, outlines, claims, transcripts, media, interjections and shares have no pack renderer. |
| `course` | withheld | Course outlines, sections, generated blocks and their offline copies have no pack renderer. |
| `chat_and_retrieval` | withheld | Assistant answers, generated retrieval output and their unbound citations and replay are withheld. Learner-authored messages keep their existing authority checks. |
| `adaptive_teaching` | withheld | Unbound Canvas presentations, alternate activities, reflection and artifact teaching are withheld. The authorized measurement check and its saved receipt use their existing assessment contract. |

The pilot adds no replacement copy. Any learner-facing message for an empty Quiz, withheld grading comments, unavailable source or navigation text, or an unavailable generated feature needs owner approval before it is added. Existing denial and unavailable responses provide the transport status. Original-file export and learner-authored work keep their existing authorization. Teaching-copy exports withhold unsupported copies and unproved Quiz feedback while retaining the learner's answer where available.

## Transaction and retention

The writer that runs second records each passing teaching-lineage/check-item pair in `learnSeparationProofs`. Session and Quiz publication compare against the reserved inventory. Family publication reloads the staged forms and compares against prior published teaching, including its source examples. Teaching history that cannot be reconstructed closes reservation. A zero-reservation publication records no pair proof. Quiz and session can share canonical case identity, with distinct publication and pair evidence for their exact content.

A proof pins the teaching artifact and revision, payload, lineage and source manifests, whole teaching projection, check case and family/item/scoring revisions, prompt and scoring digests, support manifest, and the complete compared inventory commitment and membership. Publication and reservation use Convex transaction conflict detection and the existing owner catalogue guard. Family publication rejects a stale validation when the catalogue changed between validation and reservation. A family lease can begin against the already published pack session in the test runtime and pins that session revision. Unrelated catalogue advances after a committed proof can preserve that pair while its exact content, history basis, sources and authority remain live.

Standalone Quiz lineage pins the heading, description, difficulty, language and citation label with the question. Metadata edits go through the same reservation comparison as question edits and corrections. Lesson publication creates the blocks, claims, and rubric together. Later retention writes remove their content and revoke evidence. A fresh family revision can reuse the canonical cases from a stale lease. Staged comparison reads the leased family and exact item revisions, and published comparison resolves one published item per reserved case. Prior exposure still prevents reservation.

The comparison verifies the check renderer, source and key before scanning for collisions. Check drift yields `comparison_coverage_unknown`. Reads of admitted Quiz or lesson content check the exact current payload, publication and pair proof for each reserved item. Unsupported surfaces are withheld at the teaching boundary even if their earlier content has independent C4 lineage.

Practice and its replay require the current pair and live lineage, check, source and disclosure authority. Superseded or purged content cannot use the retained decision. The immutable proof has no source text, prompts, answers or scoring payload. Void and thread deletion preserve it as lineage metadata and remove or detach its authorizing parents under their own rules. Account deletion drains it in the existing bounded batches. Owner exports include decision, coverage and ordinary row metadata, with the pins and inventory withheld.

## Bounds and evidence

| Seam | Ceiling for comparison work |
| --- | --- |
| Teaching publication | The existing owner-case scan takes up to 257 rows, or up to 257 from each of the artifact reservation indexes with a 256-distinct-case limit. The pack validates up to four reserved items and compares all ten lesson blocks as one inventory. |
| Check reservation | The same owner-case ceiling applies. The reverse scan reads at most 33 teaching lineages and 17 session contents, with overflow denied above 32 and 16 respectively. Earlier reservations outside the one pack family close this slice. |
| Typed reads | A supported session projection reads up to 21 linked rows, including the eleven-block sentinel, two claims, two supports and six source rows. Each supported check adds at most 25 document reads including sentinels and its published validation rows. Check support requires three claims with one support each and the same complete source. |
| Retained proof | At most 32 teaching lineages by four checks, for 128 exact pairs per comparison commit. Each pair reads at most two prior rows before writing. Post-seal comparison reads one case, one item projection, one session projection, up to two catalogue rows and up to two matching proof rows, a total of up to 51 additional rows per comparison. |
| Bytes | Each typed comparison is at most 32 KiB, with a 4 KiB text-field ceiling. Each added DB comparison scope uses the lineage reader's 4 MiB and 2,048-range budgets. A practice-open command can compare up to six times when it also publishes and rereads both feedback and the lesson. Existing producer, response and Convex transaction ceilings apply to the whole command. |

Family commands quarantine on comparison read-budget exhaustion before recording proofs. The staging writer checks all item and scoring-spec sizes before writing any member. Its 32 KiB item and 64 KiB scoring-spec caps overlap with the write-cap registry in [#613](https://github.com/wescodess/budds/pull/613).

Registered tests cover reserve-first and teach-first publication, Quiz case reuse, first practice and a separate first-practice journey after a lost scoring response. The loss journey seals a Canvas response in the test database, stubs the scoring transport, and leaves the saved result unconfirmed with no authoritative attempt. The suite checks leak rejections, unsupported coverage, stale catalogue pins, supersession, source purge, a deleted cold grant on practice replay and disabled capability. The fixtures provision the catalogue, owner, accepted source, form-comparability and scorer inputs. The two production comparison adapters run without fixture verdicts or pre-inserted separation receipts.

Activation remains on hold. [#608](https://github.com/wescodess/budds/issues/608) still needs a separate Canvas continuation rebuild covering current publication, cold-grant authority, stale score-driven teaching and reflow. Additional leakage rules, held-out miss and abstention targets, replacement material and pack content approval remain owner decisions. See the [measurement readiness handoff](../operations/learn-v2-measurement-readiness.md).
