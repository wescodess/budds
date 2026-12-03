---
status: accepted
---

# Reserve search charges before dispatch

## Context

The Phase G discovery waterfall shares a USD 25 monthly ceiling across providers and callers. Concurrent requests, ambiguous outcomes, and different provider reset dates can leave charges unresolved. [Search reservation decision](https://github.com/wescodess/budds/issues/482#issuecomment-7384380638)

## Decision

Before each external discovery attempt, commit provider allowance and possible spend in one Convex transaction. Pin the provider's accounting window and the product's UTC spend month separately. Seal a single-use dispatch permit before egress. Once dispatch is authorized, count its maximum possible charge against the shared ceiling until it is reconciled against reliable evidence tied to the original dispatch, provider, and accounting window.

## Consequences

An ambiguous outcome retains its full hold. Expiry or cancellation releases only an undispatched reservation, and period rollover preserves unresolved exposure in each period that can still be charged. Accounting settles independently of delivery, and discovery candidates remain transient.

Provider accounts, keys, and operating limits are pending the owner's decision. [Owner decisions, items 27–28](https://github.com/wescodess/budds/issues/644#issuecomment-7384411089)
