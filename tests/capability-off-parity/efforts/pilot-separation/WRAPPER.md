# `pilotSpaceFunctions.ts` with every capability off

`convex/lib/pilotSpaceFunctions.ts` never reads `LEARN_MEASUREMENT_CAPABILITIES`, so it behaves the same with capabilities on or off. It never writes. Its only effects are extra index reads and a thrown `ConvexError({ code: PILOT_GENERATION_OFF })` or check-write error.

## Builders

| Export | Context wrap | Scope guard |
| --- | --- | --- |
| `query`, `mutation`, `internalQuery`, `internalMutation` | yes | when the validator has a pilot-scoped ID field |
| `action`, `internalAction` | no (actions have no `db`) | when the validator has a pilot-scoped ID field |
| `pilotQuery`, `pilotMutation`, `pilotInternalQuery`, `pilotInternalMutation` | yes | no |

Registration throws when a definition has no `args`. Otherwise the registered args, returns and visibility match `_generated/server`.

## Context wrap

- `pilotMarkerReadContext` adds per-transaction memo maps under symbol keys. It does no reads.
- `protectLearnCheckWrites` is used in mutations only. It proxies `db` and does no reads. It throws on any `replace` of a `learnAssessmentOpportunities` row, and on a `patch` or `insert` there that sets `reasonCode` or a failure `phase` (`abandoned`, `cancelled`, `invalid`), unless the write goes through `patchCheckState`. Ordinary fixtures cannot hold `learnAssessmentOpportunities` rows, which are a measurement collection.

## Scope guard

The guard is active only when the call's arguments include at least one ID of a pilot-scoped table.

1. Query or mutation: a `db` proxy watches `get` results and `take`, `collect`, `first`, `unique` and `paginate` results.
   - A watched target in a table that stores pilot scope stops counting once it is loaded.
   - A loaded target row owned by the caller with `pilotScoped` or `pilotSpaceId` throws.
2. Targets still unresolved at the first effect or at return, plus every target in a table that does not store scope, are checked:
   - **Owned call** (public, or internal with a `tokenIdentifier`, `userId` or `ownerId` string argument or an identity): `learnPilotFolderTombstones.by_userId_and_provisionedOnly`, `first()`. The result is memoized per owner per transaction. The read is skipped when the handler already observed the owner's `users` row as ordinary through `currentLearnV2Access`.
   - **Unowned internal call**: `learnPilotRetirementRows.by_rowId` for each target, plus `learnPilotFolderTombstones.by_folderId` or `.by_learningVoidId` (`unique()`) for each folder or Void target.
3. Before the first effect of an owned call, each root target still not loaded is checked. Effects are `insert`, `patch`, `replace` and `delete`; scheduler `runAt`, `runAfter` and `cancel`; storage `store`, `delete` and `generateUploadUrl`; and `runMutation`. Root tables are `folders`, `learningVoids`, `learnBlueprints`, `learnBlueprintRevisions` and `learnObjectives`. Each check reads `by_folderId`, `by_learningVoidId` or `learnPilotRetirementRows.by_rowId`.
4. Action: `ctx.runQuery(learnV2PilotSpaces:assertActionTarget)` runs before the handler and does the reads in step 2 inside a nested query.

For an ordinary owner every one of these reads is an empty range: 0 documents, 0 bytes.

## Measured on the PR head

These are paired probes through the gate's read tracing, wrapped builder against `_generated/server`, for an ordinary owner with no markers:

| Probe | Extra reads |
| --- | --- |
| no scoped args; target loaded before writing; `pilotMutation` | none |
| child-table target not loaded, then a write | `by_userId_and_provisionedOnly` |
| query or action with a folder target | `by_userId_and_provisionedOnly` |
| folder target not loaded, then a write | `by_userId_and_provisionedOnly`, `by_folderId` |
| folder and Void targets not loaded, then a write | `by_userId_and_provisionedOnly`, `by_folderId`, `by_learningVoidId` |
| internal mutation or action without an owner, folder target | `learnPilotRetirementRows.by_rowId`, `by_folderId` |
| the same with folder and Void targets | 2 × `by_rowId`, `by_folderId`, `by_learningVoidId` |

## Bound across registrations

From the registered validators of the 687 root Convex functions on the PR head:

- 295 add no reads: 163 use `pilot*` or plain builders, and 132 have no scoped arguments.
- 331 add at most one compact empty range.
- 61 can add more than one in the worst case. These are owned writers with root-table targets, and unowned internal functions with more than one target or any root target.

"At most one compact empty range" does not hold for those 61 without a production change. For an owned writer, the worst case happens only when the handler writes before loading its root targets.

## At runtime

The 61 are a static worst case. The owned writers sampled (`folders:renameFolder`, `folders:createSubfolder`, `tasks:create`, `documents:createDocument`, `learnV2Lifecycle:createLearningVoid`) load their folder before the first write. The root check then finds it resolved and reads nothing more. Each case's read trace shows the real cost.

The 16 unowned internal functions in the 61 do pay per target. Their targets in tables that do not store scope are checked even after the handler loads them.

## Same-owner parity

#620 requires an ordinary call to cost the same whether the caller has no pilot, another user has one, or the caller has one. `server/api/pilot-ordinary-registrations.test.ts` checks this for every registration, and its "same owner" setup is a provisioned-only pilot. Today every check stays target-precise, so all three setups read the same empty ranges.

A single owner-level read cannot keep that. Any read that finds a provisioned-only marker returns the marker document when the caller owns one, so the same-owner setup pays one more range and one more document than no pilot. It also puts the marker in the read set of the caller's ordinary transactions, so they conflict with retirement and withdrawal writes to that marker.

The candidate patch (`~/.budds-orchestrator/620-wrapper-owner-gate.patch`, with tests in `620-wrapper-owner-gate.test.ts`) does exactly that:

- It cuts the ordinary probes from 3 ranges to 1.
- It fails about 420 more existing tests than the unchanged code: 258 of them in the same-owner registration parity suite, plus Separation, reports, export and Today tests.
