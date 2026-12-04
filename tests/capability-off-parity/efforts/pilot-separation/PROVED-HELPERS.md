# Proved-helper suites

These suites will replace per-caller cases for helpers that most changed registrations import. Each suite runs every input class twice, on the merge base and on the PR head, with every measurement capability off. It asserts the same return value or thrown error, the same read trace, zero writes and zero scheduled jobs. The suite format comes from #683. These are the inputs to write once it lands.

## `learnV2PrivacyReadContext.ts` (`privacyRead`, `readScope`, `PrivacyReadBudgetExceeded`)

What changed since the base:

- `PrivacyReadBudgetExceeded` is now exported.
- `readScope` takes `Pick<ReadCtx, 'db'>`, a type change only.
- `privacyRead` moved its memo into a new export, `memoizedPrivacyRead`, keeping the same key and the same stored promise.

Exports to cover:

| Export | Callers (files / calls) |
| --- | --- |
| `privacyRead` | 13 / 43 |
| `memoizedPrivacyRead` (PR-only) | 2 / 5 |
| `createResponsePrivacyReadContext` | 10 / 24 |
| `responsePrivacyReadContext` | 8 / 16 |
| `invalidateResponsePrivacyReadContext` | 1 / 3 |
| `privacyReadBudgetExhausted` | 2 / 4 |
| `remainingPrivacyReadBudget` | 2 / 7 |
| `propagatesResponseReadBudget` | 2 / 4 |
| `PrivacyReadBudgetExceeded` | 6 / 15 |

Input classes callers pass:

- **Context:** a plain query or mutation context with no scope; a context from `createResponsePrivacyReadContext` that is fresh, partly spent or exhausted; a strict context (`throwOnBudgetExhaustion`); a context nested through `responsePrivacyReadContext`; and a scope found only on `ctx.db`. With `responses` off, a scope on `ctx.db` is ignored.
- **Keys:** a constant key (`['learn-v2-access']`, `['account-deletion-tombstone']`); a row-ID key (`['thread', id]`, `['payload', id]`); a composite key with booleans, revisions or limits (`['source', id, allowUnaccepted]`, `['measurement-claims', itemId, limit]`); and a repeated key that must hit the memo.
- **Unavailable value:** `false`, `true`, `null`, `[]`, or an object such as a projection or `{ bodyAvailability: 'unavailable', … }`.
- **Read callback:** resolves; reads past the budget, which throws `PrivacyReadBudgetExceeded`; throws another error.
- **After a write:** `afterWrite()` with and without an ID, then the same key again.

## `learnV2Access.ts` (`currentLearnV2Access`)

What changed since the base: after the `users` row is read, `observePilotAuthority(ctx, user)` records the user's pilot flags in the transaction memo. It does no reads and no writes.

Exports to cover:

| Export | Callers (files / calls) |
| --- | --- |
| `hasLearnV2Access` | 17 / 58 |
| `getLearnV2PublicStatus` | 2 / 3 |
| `requireLearnV2QueryAccess` | 13 / 45 |
| `requireLearnV2MutationAccess` | 11 / 41 |

Input classes callers pass:

- **Identity:** none (anonymous); a `tokenIdentifier` with no `users` row; a row without `learnV2Entitlement`; entitlement enabled; entitlement disabled; and an account-deletion tombstone for the token.
- **Environment:** `LEARN_V2_ENABLED` set to `true` or not.
- **Context:** plain; wrapped by `pilotMarkerReadContext`, which is how every wrapper builder delivers it; inside a measurement read context, which goes through `privacyRead` with `['learn-v2-access']`.
- **User row pilot fields:** absent, which is the ordinary base row, and present, to prove the observation stays out of the result.

The suite also checks that a later boundary call in the same transaction does no marker read when the observed state is ordinary.

## `pilotSpaceFunctions.ts` (the wrapper)

What changed since the base: every builder re-export from `_generated/server` now comes from this module, so it changes all 687 root Convex functions. `WRAPPER.md` describes the behaviour.

Exports to cover: `query`, `mutation`, `action`, `internalQuery`, `internalMutation`, `internalAction`, `pilotQuery`, `pilotMutation`, `pilotInternalQuery`, `pilotInternalMutation`.

Each probe is registered through the wrapper and through `_generated/server` with the same handler, and the two results are compared.

Input classes callers pass:

- **Registration:** the `args` forms (an object of validators, `v.object`, a union), with and without `returns`, for public and internal visibility. Registered metadata must match.
- **Scoped arguments:** none; a single ID of a table that stores scope; a single ID of a pilot-scoped table that does not store scope; a root (`folders`, `learningVoids`, `learnBlueprints`, `learnBlueprintRevisions`, `learnObjectives`); an array of IDs; nested and optional fields; a string field mapped to a table that holds a non-ID string, such as `jobId`.
- **Owner:** identity; a `tokenIdentifier`, `userId` or `ownerId` string argument; none (internal).
- **Handler order:** loads every target before its first effect; writes before loading; only reads and returns; throws before and after an effect; schedules work; uses storage; calls `runMutation`.
- **Data:** ordinary rows that exist; missing rows; malformed ID strings.
- **Action:** public and internal, with and without an owner, through the nested `learnV2PilotSpaces:assertActionTarget`.

The read trace may differ from `_generated/server` by at most the bound that `WRAPPER.md` states. Everything else must be equal.
