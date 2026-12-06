# Internal baseline dashboard: design decision

**Approved:** 2026-12-01, by the owner, through the UI design gate for #367. It is implemented in C8.1 (#443).

## Chosen

**Concept 2, "Population matrix"** (`approved.html`).

The layout is a grid. Its columns are the populations: Today, Today with Canvas check, and Canvas. Its rows are verified learning gain and false mastery, each at day 7 and day 30.

Each tile shows its status chip first. Below that come the value, a "k of n paired" line, a compact interval chart, and one line per scorer stratum. A population that is not admitted appears as a single dashed column.

Opening a tile shows a right-hand drawer containing:
- the coverage funnel
- outcome counts
- starting bands
- forms
- quality

Before a sealed report exists, the grid keeps its shape and every tile states its reason.

## Owner's words (the selected answers, verbatim)

- Round 1 pick: "2 Population matrix (Recommended)"
- Satisfaction: "Satisfied with Concept 2"
- Additions: "Approve all additions"
- Tab colour: "Keep the app's neutral tabs (Recommended)"

## Approved additions to the design system for this surface

- An internal route under `app/pages/app/learn/internal/`.
- A "Baseline report" sidebar item, shown only with a viewer grant.
- A composed interval chart: an observed point, a band for the missing-outcome bounds, and a whisker for the 95% interval.
- Status chips built from the outline Badge, with a dot or icon and foreground text.
- A dashed "Synthetic" chip on cells that carry fixture-only evidence.

## Kept as is

Selected tabs and segments stay the app's neutral `ui/tabs` style. Blind judges flagged this; the owner kept the existing system.

## Rejected (round 1)

- `rejected-1-status-ledger.html`: one dense table grouped by population.
- `rejected-1-question-report.html`: a question-led document report.
- `rejected-1-horizon-comparison.html`: population tabs with day 7 and day 30 side by side.
- `rejected-1-readiness-checklist.html`: a pre-reading checklist with results beside it.

## Concept-check fixes already in the approved file

- Links use foreground text with an amber underline and chevron.
- The sidebar selection is a plain border and tint.
- The stale export note reads "Refresh this report before exporting."
- Access denied tells the reader to ask the project owner for access.

## Open contract questions for C8.1

Resolve these against the real report API before building:
- How a not-admitted Canvas population reaches the UI. Groups that fail publication are omitted.
- Whether `offline_contract_only` is a report reason code. Today it is an item-family code.
- What range input Refresh offers. `requestReport` needs an enrollment range and a cutoff.

## Notes

- Every number in the mockups is synthetic fixture data.
- The mockup control strip at the top is not part of the design.

## Amendments

### 2026-12-01: not-admitted column without counts

**Reason:** privacy. The report contract (#614, #616) withholds considered counts, because counts for overlapping runs could be differenced to expose a small group. The approved "N considered, 0 admitted" line can never be shown.

**Owner's selected answer (verbatim):** "\"Not admitted\" plus the reason (Recommended)"

**Change:** the dashed not-admitted column shows the "Not admitted" chip and one line, "Canvas joins only after owner approval.", with no counts. `approved.html` is unchanged; this amendment overrides its not-admitted column copy.

### 2026-12-01: provenance-unknown line replaces the Synthetic chip (provisional)

**Status:** provisional. Decided under the owner's standing auto-accept instruction. The owner confirms it before anything reaches `main`.

**Reason:** report v3 carries no synthetic-evidence marker. The marker is follow-up #627. The C1 contract requires dashboards to show evidence provenance as unknown for every v3 report until that marker ships, so no cell can claim to be synthetic or live.

**Change:** the dashed "Synthetic" chip is removed from the approved additions. Every sealed report shows one compact, neutral line under the report metadata instead: "Evidence provenance unknown. This report doesn’t record whether its evidence is synthetic or live." It is page-level, not a per-cell chip, and uses the existing muted metadata text with an info icon. The approved Fixture evidence state has no build counterpart until #627 defines the marker.

### 2026-12-01: one unavailable state for failed reports (provisional)

**Status:** provisional, on the same basis as the entry above.

**Reason:** the final report contract (#616) returns a single `report_unavailable` receipt, with no population admission, for every terminal failure. That includes runs with no eligible population and runs invalidated after sealing. The dashboard cannot know which case applies.

**Change:** the approved "No eligible population" and "stale" report states are not built. Both show the single unavailable state: the "Not available" chip in every tile and the banner "This report isn’t available". The banner gives no reason, because the server does not supply one. Cells inside a sealed report keep their own no-eligible-population status.

### 2026-12-01: signed-in visitors without a grant get a 404 (provisional)

**Status:** provisional. Auto-accepted under the owner's standing instruction of 2026-12-01. The owner confirms it before anything reaches `main`.

**Reason:** the approved denied state would tell any signed-in learner that an internal report route exists. Discovery returns no grant for them, so the page has nothing to deny yet.

**Change:** a signed-in visitor whose discovery returns no current grant gets the app's 404, the same as with reports off. The approved denied state ("You don’t have access to this report", pointing to the project owner) is kept for denials that come back from audited reads, such as a grant revoked while the page is open.

### 2026-12-01: withheld populations and an incomplete report list (provisional)

**Status:** provisional, on the same basis as the entry above.

**Reason:** publication can withhold a population of five or more learners when its groups or outcome subsets fail disclosure, so the withheld column can't claim the population is small or empty. Discovery can also stop at its read budget (`isComplete: false`) and return no run even when one exists, so "No report yet" would overstate what the API says.

**Change:** the withheld column reads "Not published for this report." When discovery is incomplete and returns no run, every tile shows an "Unconfirmed" chip with "Report list incomplete", the banner reads "The report list couldn’t be read completely" with "A report may exist that isn’t listed here. Try again in a moment.", a Try again button reads discovery again, and Refresh stays off with "Refresh waits until the report list is read in full."

### 2026-12-01: fallback seals, not-admitted copy and climb fidelity (provisional)

**Status:** provisional, on the same basis as the entries above.

**Reason:** C1.4 says the dashboard displays, pages and exports whatever seal the ordinary manifest read returns, so a failed or invalidated latest run no longer replaces a readable earlier seal. Design climb round 3 asked for the not-admitted column, the disabled Export while building and the matrix hint to match `approved.html`.

**Change:**
- When the ordinary read returns an earlier seal and the exact read of the latest run is no longer building, the earlier seal stays on screen with a muted banner: "The latest report run isn’t available" and "An earlier sealed report for this range is shown instead. Refresh to build a new one." Polling stops and Refresh is enabled.
- The not-admitted column restores "All four measures withheld for this population." Its second line reads "0 admitted. Canvas joins only after owner approval." The contract returns `considered: null` for every population, so the approved "N considered" count is not shown, in line with the earlier no-counts amendment. The "0 admitted" part is the contract's policy zero and appears only when the manifest supplies it.
- Export is disabled while a new report builds, as in `approved.html`, with no extra note.
- "Open a cell for its denominators." appears only when the matrix has at least one tile that can be opened.
- Banner bodies and the provenance line use foreground text, because muted text is below AA on light cards.

### 2026-12-01: report sessions and the neutral shell (provisional)

**Status:** provisional, on the same basis as the entries above.

**Reason:** review gate rounds 1 to 3 found repeated identity and report-state defects, so the dashboard moved to one report session per confirmed Convex principal and grant (#617).

**Change:**
- `/app/learn/internal/**` renders on the client only. Before the session decides, the page shows a neutral shell: the title "Budds" and the word "Loading", with no route-specific text.
- An audited denial from any report command ends the session and shows the approved denied state until the signed-in account changes.
- Export is disabled while a Refresh command is pending as well as while a new report builds.
- The mobile "Open a cell for its denominators." hint follows the active population tab.

### 2026-12-01: suspension, restore and shared denial (provisional)

**Status:** provisional, on the same basis as the entries above.

**Change:**
- Leaving the page (`pagehide`) clears all report content. A restore from the back/forward cache shows only the neutral loading shell until the session and a fresh Convex token are confirmed over the network. While offline it stays on that shell and retries when the browser is back online.
- An audited denial on the page hides the sidebar's Baseline report link at once. The denied state is kept for the signed-in account through a temporary Convex credential drop and clears only when another account signs in.
- Copy report reference follows the Export rule: it is unavailable while a Refresh is pending or a new report builds, and a Refresh that starts mid-export cancels the export.

### 2026-12-01: documented viewer residual for open tabs (provisional)

**Status:** provisional. Auto-accepted under the owner's standing instruction of 2026-12-01 after review gate rounds 1 to 5 each found another cross-tab or cross-account browser race. The owner confirms it before anything reaches `main`.

**Reason:** the report threat model keeps learners strictly separate and treats viewer-grant holders as trusted staff with documented residual access.

**Residual:** in an open, resumed or restored tab of a browser where a viewer was signed in, report data that was already loaded, or that the tab's still-valid viewer credential can read, may remain visible until the tab's next check detects a session change. The server never returns report data to a principal without a live grant. Every new read is authorized server-side. It is also listed under the C1.4 viewer-grant residuals in `docs/plans/learn-v2-c1-public-api-contract.md`.

**Kept mitigations:** the `pagehide` wipe, network revalidation on restore, session expiry measured on a monotonic clock, the account-keyed denial and authority read from the installed Convex credential. No cross-tab broadcast or extra refetching is added.

### 2026-12-01: restore confined to the dashboard page (provisional)

**Status:** provisional, on the same basis as the entries above. It replaces the restore details in the suspension entry above.

**Change:**
- Only the mounted dashboard page confirms a restored tab. It refetches the Better Auth session and waits for the account's Convex readiness, with one attempt at a time, a 20-second limit per attempt and four retries. It does not re-authenticate Convex; the installed token must already name the refetched account.
- When the retries run out, the page shows a neutral state with no route-specific text: "Couldn’t confirm your sign-in", "Check your connection, then try again." and the existing "Try again" button.
- The sidebar never runs auth work. It hides its link on `pagehide` and shows it again through ordinary discovery when the page is shown.
- A refresh that a newer run replaced settles with the live announcement "A newer report replaced this refresh."

### 2026-12-02: reload on restore and the account-mismatch state (provisional)

**Status:** provisional. Auto-accepted under the owner's standing instruction. It replaces the restore entries above.

**Change:**
- A back/forward cache restore of the dashboard page reloads the page with the browser's plain reload, which gives a fresh document, session and Convex client. Leaving the page still clears all report content first. The custom restore and its retry screen are removed.
- When the signed-in user and the installed Convex token name different accounts, the page shows a neutral recovery state with no route-specific text: "Your sign-in changed", "Reload the page to continue." and a "Reload" button. No report reads run while the mismatch lasts.
- A refresh whose run finishes while discovery cannot list any run settles to the incomplete-list state with the live announcement "The refresh finished, but the report list couldn’t be read completely."
- When an export page finds the shown seal unavailable, the seal is cleared and the report reloads through the ordinary manifest read; Export and Copy report reference stay off until it finishes.

### 2026-12-02: one decision table for report states (provisional)

**Status:** provisional, on the same basis as the entries above.

**Change:** the shown state, polling, settling of a requested run, Export and Copy enablement and the live announcement now come from one pure decision table (`reportDecision.ts`). It uses no new visual states. Effects a viewer can notice:
- A requested run whose own seal is readable is shown as soon as it seals, even when the report list can’t be read, and is announced as "The new report sealed and is now shown."
- While a requested run builds, the last readable seal stays shown under the building banner, even when the list is incomplete or its read fails.
- A requested run that ends without a readable seal shows the readable fallback with its note, the unavailable state or, when the list can’t be read, the incomplete-list retry state, and is announced as "The refresh didn’t finish." The "The refresh finished, but the report list couldn’t be read completely." announcement is withdrawn.
- When the signed-in user and the installed token disagree, the "Your sign-in changed" recovery state shows even if this account was denied earlier; the denial returns once the accounts agree.

### 2026-12-02: report states derived from stored inputs (provisional)

**Status:** provisional, on the same basis as the entries above.

**Change:** the session stores only inputs (authority, Refresh gate, discovery snapshot, the requested run and its exact status, the ordinary read of the displayed target, and a watched build), and every shown state is computed from them through the decision table. Effects a viewer can notice: Export and Copy are available as soon as a Refresh settles; a run that replaces a refresh keeps its building banner and the Refresh gate while it builds; "A newer report replaced this refresh." is announced only while that newer report’s own seal is shown, and an unavailable replacement is announced as "The refresh didn’t finish." No copy is added.

### 2026-12-02: replacement announcements and read errors (provisional)

**Status:** provisional, on the same basis as the entries above. It refines the entry above.

**Change:** a Refresh keeps its record, including the run that replaced it, after it settles. "A newer report replaced this refresh." is announced whenever the replacing run's own seal is shown, including when it seals after later polls. A failed read no longer ends a known build or re-enables Refresh; the building banner stays until a final result arrives. The live region always reflects the current state and clears when there is nothing to announce. No copy is added.

### 2026-12-02: replacement first, first-build wording and refusals (provisional)

**Status:** provisional, on the same basis as the entries above. It refines the two entries above.

**Change:**
- A readable seal of the run that replaced a Refresh settles that Refresh at once, even while the original run still reports building or can’t be read. It is announced as "A newer report replaced this refresh.", polling stops, and Export, Copy and Refresh become available.
- While a first report builds with no sealed report to keep, the live region says "Building a new report. Results appear here when it seals." It joins the building banner’s existing title and body text. **New announcement copy, provisional.**
- A known build and a confirmed seal stay shown, with the build banner and the Refresh gate, when the newly listed run’s first read fails. They change only when that run returns a final result.
- A seal confirmed by the exact read of a requested run is shown from that read. A failed ordinary read can no longer hide it.
- A terminal receipt from the ordinary read settles a Refresh when the exact read keeps failing. A failed cell page stays a retryable error.
- Refusals from the report endpoints end the report session. "Learn access denied" shows the denied state. "Unauthenticated" and "Account deletion is in progress" return to the neutral loading state with no report shown. No other copy is added.

### 2026-12-02: stalled reads, page receipts, server-anchored cutoff and menu focus (provisional)

**Status:** provisional, on the same basis as the entries above.

**Change:**
- After five consecutive failed reads, automatic polling stops and the existing "The report didn’t load" state shows. Its "Try again" re-reads the list and the report, and polling resumes while a build is still known.
- A Refresh that another run replaced reads that run without waiting for the original run’s own read.
- A cell page that returns a receipt is checked against a fresh manifest read. If the run is still sealed, it is a retryable error; otherwise the honest unavailable, protocol or building state shows.
- A sealed report is read and exported up to the page count the report contract allows. An export with no final page downloads nothing and shows "Export failed".
- The Refresh cutoff is the browser clock, capped at the server time estimated from the signed sign-in token’s issue time plus elapsed time, rounded down to a whole millisecond. A token without an issue time falls back to the browser clock. The estimate assumes the token issuer’s clock agrees with the report server’s. When the server refuses a Refresh as protocol-not-frozen but the grant shows the protocol was frozen before the range starts, the notice says "Refresh didn’t start" with "The report couldn’t start. Try again in a moment." **New copy, provisional.**
- When a download disables the Export button, focus moves to Refresh, or to the report heading when Refresh is unavailable.

### 2026-12-02: unconfirmed runs, refusal codes and keyboard scrolling (provisional)

**Status:** provisional, on the same basis as the entries above.

**Change:**
- When an earlier seal is readable but the newer run's status can't be read, the seal shows without a building banner. Export and Refresh stay available, a muted note reads "The latest report’s status couldn’t be confirmed" with "An earlier sealed report for this range is shown instead. Try again in a moment.", and a "Try again" action re-reads. **New title copy, provisional.** The body joins existing sentences. A build is shown only when a Refresh is pending or a read has confirmed it. A confirmed build keeps its own run and cutoff in the banner until a newly listed run has been read.
- Refusals are classified by the server's structured error code, not message text. A copy of the report reference completes its announcement only while the same seal is still settled.
- The drawer's band table can be scrolled by keyboard: its scroll area is a named, focusable region.

### 2026-12-02: range checks, read deadlines and announcement scope (provisional)

**Status:** provisional, on the same basis as the entries above. No copy is added.

**Change:**
- A sealed report is shown for a different run only when both enrollment bounds match. Otherwise the page shows the retryable "The report didn’t load" state, and Export, Copy and Refresh never act on a seal from another range.
- Every read has a 20-second deadline, after which it counts as a failed read. A new target cancels outstanding reads for the old one.
- When a refused Refresh's rediscovery lists a different run, that run is read at once.
- Repeated exact-read failures behind a readable fallback count toward the five-failure stall.
- Copy and download announcements are dropped once a different seal is shown.
- A build stays known while any authoritative response confirms it, including a manifest that still says building, so failures only count toward the stall while they leave the build unconfirmed. When the run that replaced a pending Refresh ends, the Refresh settles as "The refresh didn’t finish." whatever the original run is doing.

### 2026-12-02: scorer configuration in the drawer (provisional)

**Status:** provisional, on the same basis as the entries above. No new visual treatment.

**Change:** the drawer's existing Scorer row adds "configuration" and the short configuration digest to its text. When two strata would otherwise share a tile label and drawer heading, the short digest is appended to both so they stay distinct. A Refresh that hangs twice also restores Copy along with Refresh and Export.

### 2026-12-02: distinct stratum labels and retry focus (provisional)

**Status:** provisional, on the same basis as the entries above. Text only; no new visual treatment.

**Change:** tile labels and drawer headings are made unique separately. When strata would share a label, the label adds only the published fields that tell them apart, in this order, until each is unique: observed model, observed upstream, entry point, depth, short configuration digest, family status. Drawer headings show them in parentheses; tile labels join them with " · ". Labels that are already distinct are unchanged, and this replaces the digest-only rule above. When a "Try again" button removes itself during a retry, focus moves to the report heading.

### 2026-12-02: one live region per transition (provisional)

**Status:** provisional, on the same basis as the entries above. The visible banners are unchanged.

**Change:** while the page’s hidden live region has text, banners on the report page are not live regions, so the Building banner and the Refresh notice are announced once, through the live region. When the live region is empty, banners keep their status or alert role, for example the denied and load-error banners. After a refused page resolves to an earlier seal, it is shown as a fallback with its note, never as the run’s own new seal.

### 2026-12-02: report session driven by read facts (provisional)

**Status:** provisional, auto-accepted under the owner’s standing instruction. No visual or copy change.

**Change:** the report session now keeps per-run and per-seal facts in a pure reducer (`reportFacts.ts`), and the page is a pure function of them. The facts are each run’s latest exact status and ordinary manifest in issue order, verified seal pages, refused seals, and the open Refresh request. Every read, page and export result is applied as a fact whatever happens to the request that issued it: success, failure, a late arrival after its deadline, or supersession. Effects follow from state: the session reads a target whenever its shown state is pending without a failed read, or a seal it shows was refused after its last read. Notices and announcements belong to the seal and build state they were raised in. Visible rules that follow:
- A run’s own verified seal is shown in preference to any fallback, unless a newer status withdraws it.
- A terminal status ends Building.
- A refused seal is never shown until its pages verify again.
- An export receipt applies to its seal even after the export is no longer deliverable.
- An export notice never shows over a different seal and clears when a build starts.
- Grant and token expiry are measured against server time, estimated from the signed token’s issue time plus elapsed time, so a slow browser clock cannot keep a report visible past expiry. Reaching expiry is a fact that hides the report and disables every action.
- Refresh stays disabled while a build is known and unresolved for the target, including after the five-failure stall; "Try again" resumes checking.
- Notices and announcements also belong to the view they were raised in, and a retry clears them.
- The initial "Try again" after a failed discovery hands focus to the report heading once the report renders.

### 2026-12-02: session state and effects in the reducer (provisional)

**Status:** provisional, auto-accepted under the owner’s standing instruction. No visual or copy change.

**Change:** the reducer also holds the discovery result, the Refresh and export tokens, notices and announcements. A pure `nextEffects` decides when to read, list or poll, and runs after every event.
- A read deadline frees the page to continue and counts toward the stall, but a result or refusal that arrives later in the same session still applies.
- An operational failure never replaces a terminal status.
- A newly requested run is first read after its listing attempt finishes, even if that attempt fails.
- Grant expiry is measured from the server time in the discovery response, with the request’s round trip counted against the grant, and carries over when the session restarts.
- The "Export stopped" notice belongs to the refusal and clears when newer pages verify the seal.
- When the latest manifest names a seal whose pages can’t be verified, the page shows the retryable error with "Try again", not "This report isn’t available".
- The last verified seal from the same enrollment range stays visible during a Refresh until a terminal result or a refusal of that seal. A fallback from another enrollment range is never shown.
- No further pages are requested for a run the page has moved away from; a page already in flight still counts.

### 2026-12-02: one expiry rule and ordered results (provisional)

**Status:** provisional, auto-accepted under the owner’s standing instruction. No visual or copy change.

**Change:**
- **Server time:** the session keeps the latest server-time sample from discovery. A sample is the server time, anchored when the request was sent, so the round trip counts against every deadline. Each new sample recomputes the grant and token deadlines and re-arms the expiry timer. Before any sample, deadlines use the earliest plausible expiry: the later of the browser clock, the token’s issue time and the time elapsed since entry. Discovery always runs before any report is shown.
- **Token expiry:** when the token expires, the report is hidden and the page waits for a different token from the auth client. It never restarts with the expired token, so each credential change leads to at most one discovery. Grant expiry still restarts through ordinary discovery.
- **Arrival order:** every result keeps the issue order of the latest one applied, and an older result never overwrites a newer one. This holds for:
  - seal verification and refusal (per seal; a refusal is kept even when it arrives before the seal is known);
  - exact status and manifest (per run);
  - the Refresh command (per attempt);
  - export (per seal);
  - the discovery listing.
- **Refresh attempts:** an older Refresh response can resolve a command that is still open. Once a newer attempt is accepted, it keeps ownership.
- **Disabled receipts:** a `disabled` receipt from any endpoint hides all report data and disables Refresh, Export and Copy. The page then runs discovery once and restores the report and its actions only when that discovery confirms reports are available. If discovery reports them off, the session ends at the no-grant screen. If that discovery fails, the page shows the retryable error with "Try again". A repeated recheck within one session waits for the poll interval.
- **Authority facts:** an access denial, a sign-in refusal and `disabled` are authority facts. They apply whenever they come from the same account and grant, whatever action or generation issued the call. Only data-bearing results are fenced by order.
- **Sealed runs:** a sealed run no longer counts as Building, whether or not its pages are verified. While its pages are read the page shows Loading; if the read fails, it shows the retryable error with "Try again", and never the Building banner.

### 2026-12-02: client session findings under the report threat model (provisional)

**Status:** provisional, auto-accepted under the owner’s standing instruction. No copy change. One visible change: while a sealed run's own pages are read, the page shows Loading.

**Classification:** the report threat model (learners strict, viewers documented) applies to the client session.
- **Blocking:**
  - anything that reaches learners or principals without a grant;
  - in ordinary use: stuck states with no in-page recovery, wrong data presented as current, misclassified errors, and controls wrongly enabled or disabled.
- **Documented viewer residuals (P3):**
  - cached data that stays visible to a viewer who held a grant until the next server check, Refresh or reload. This covers expiry precision, superseded authority refusals and slow clocks;
  - staff-UI glitches that need a rare response ordering and recover on the next poll or a reload.
  - Residuals are recorded in one line each and get no additional machinery.

**Change:**
- Once a server-time sample exists, it alone decides expiry, so a fast browser clock can't end a valid grant early. Samples are ordered by discovery issue order.
- After a `disabled` receipt, every action stays suspended until a confirming discovery succeeds. A failed confirmation shows the retryable error with "Try again" only. A successful one clears stored `disabled` receipts and re-reads the target.
- The displayed target's own sealed manifest resolves its build status, whatever an earlier exact read said. The page shows Loading, then the retryable error, and never Building. This includes a replaced Refresh whose replacement has sealed.
- Grant expiry uses the earliest returned `expiresAt`.
- Each same-account token renewal runs exactly one discovery.
- The Refresh cutoff comes from the latest discovery sample, anchored when the response arrived, capped by the browser clock so that it never runs ahead of server time, and floored to a whole millisecond. Before any sample, the earlier rule applies: the earlier of the browser clock and the token's issue time plus elapsed time.
- Refresh is gated on suspension, both the button and the command.

**Documented residuals:**
- A slow browser clock with an older server sample can keep a viewer's report visible until the next discovery corrects the deadline.
- A refusal from a superseded discovery, or a listing that arrives out of order, can be ignored until the next poll, Refresh or reload.
- An older Refresh attempt can block a newer success until the next poll or Refresh.
- Before the first server sample, a token that has already expired can leave a neutral Loading state until discovery or a new credential arrives.
- A late `disabled` export receipt that arrives after a newer `available` discovery can suspend the page until the next poll or server check.
- A browser clock running behind the server makes the Refresh cutoff earlier than server time by that difference. The report shows the cutoff it used.

### 2026-12-02: discovery under clock skew, shown Refresh bounds and repeated announcements (provisional)

**Status:** provisional, auto-accepted under the owner’s standing instruction. No copy change.

**Change:**
- One expiry rule covers startup and resume. Any credential the auth client has installed for the signed-in account runs discovery, and expiry is enforced only after discovery answers, by the server-time sample when there is one. A browser clock running ahead therefore no longer leaves a valid viewer on Loading. The session also honours the installed token's own expiry.
- Every completion announcement produces a fresh live-region update, including when the message repeats.
- Refresh submits exactly the enrollment bounds the banner shows. The cutoff is taken separately at submit time. If the bounds would have to move, for example after the clock went back, the banner updates and nothing is submitted.
- Copy and Export clear the live region when they start and publish their completion once the cleared state has rendered, so repeating either one is announced each time. "Try again" replaces the error with Loading while it runs, so a repeated failure is announced again.

### 2026-12-02: authority before expiry, and one rule for user actions (provisional)

**Status:** provisional, auto-accepted under the owner’s standing instruction. One new string, recorded below.

**Change:**
- Authority responses apply before any expiry check: a `disabled` or no-grant discovery, a grant change, a `disabled` receipt and every refusal. An unsampled browser clock is never proof that the token has expired. Before any server sample, an expired-looking token only hides report data and actions. It never discards a server response, blocks discovery or ends the session. Discovery now also returns `serverTime` when reports are off.
- Copy, Export, Refresh, "Try again" and the capability recheck all run through one action rule:
  - on start, the action's previous notice and announcement are cleared and its pending state shows;
  - on completion, the outcome is published after the cleared state has rendered, so a repeated outcome is announced again;
  - a success clears that action's earlier failure notice.
- Report actions stay suspended while a capability recheck is pending.
- "Try again" and the recheck announce their outcome: the error or incomplete-list title on failure. On success they announce the page's own announcement when there is one, otherwise "Checked for the latest report." That last string is new provisional copy.
- A confirmed build of a replacement run stays watched after a replaced Refresh, even when the Refresh record is retained and a later status check fails. It stays watched until that run returns a terminal result or reaches the five-failure stall. Export and Copy stay off while it is watched.
- Every place that names a population uses the matrix's population resolver and labels, including the unlinked false-mastery footer, so a Today-flow stratum checked on Canvas reads "Today with Canvas check".

### 2026-12-02: neutral pre-grant failure and settled action outcomes (provisional)

**Status:** provisional, auto-accepted under the owner’s standing instruction. One new string, recorded below, and one visual change to the pre-grant failure state.

**Change:**
- Before discovery confirms a grant, every state uses the neutral shell, including a failed or timed-out discovery and its retry. The failure state shows the Loading skeleton, a neutral line, "Couldn’t connect. Try again in a moment." (new provisional copy), and "Try again". It uses no report wording and keeps the "Budds" title. The other pre-grant states, Loading and the sign-in mismatch, were checked and already contain no report wording. The denied state appears only after a grant-scoped refusal, which needs a grant.
- "Try again" and the capability recheck announce only once the action has settled, meaning discovery plus every follow-up read, and the outcome comes from the resulting view:
  - the target's own verified seal, with discovery and its read confirmed: the page's own announcement if any, otherwise "Checked for the latest report.";
  - an unconfirmed latest report, a fallback, a failed discovery or a failed read with an earlier seal still shown: "The latest report’s status couldn’t be confirmed";
  - a build, an unavailable run, a placeholder or an error: that state's existing banner title.
- Banner titles come from one shared constant, so the banners and the announcements stay in sync.
- When a capability recheck clears a suspension, the target is always re-read.
- A recheck that confirms reports are off, or that the viewer has no grant, goes straight to the not-found state with no restart or extra discovery. Other open views are told to check again.
- While "Try again" or another action is pending, the hidden live region is the only announcement source. Banners don't switch to alert or status in between, even if the view or target changes mid-action. Every action that starts also finishes, so a pending announcement never sticks.
- When a focused Refresh or Export control becomes disabled, focus moves to the report heading. Copy leaves focus on the enabled Export control. The existing rule for closing the export menu onto a disabled trigger is unchanged.
- Tiles count only not-yet-due episodes as "not yet due", as in the approved design. The drawer lists open windows on a separate line: "N episodes (or claims) with the check window still open." The approved design has no wording for this, so the line is new provisional copy and appears only in the drawer.

### 2026-12-02: settled rechecks, the generic 404 and seal facts (provisional)

**Status:** provisional, auto-accepted under the owner’s standing instruction. No copy change.

**Change:**
- Every action (Refresh, Export, Copy) stays suspended until a capability recheck has settled, meaning discovery plus every follow-up read. If the follow-up read fails, the retained seal shows in the existing unconfirmed state with "Try again". The model-based harness now includes a capability flicker and checks that no action is enabled while a recheck is unsettled or the session is suspended.
- When "Try again" or a recheck settles on a readable fallback, it announces "The latest report’s status couldn’t be confirmed", even if the latest run's receipt was terminal. The fallback rule applies before the terminal-run rule.
- Once a run's own seal has been observed, that fact is kept until a newer terminal status withdraws it, even when a later read returns a fallback after its pages were refused. A known own seal also ends the watch on a replaced Refresh's earlier build.
- Showing a run's own pages is separate from knowing that the run sealed. Once a seal is refused and a newer manifest names a different readable seal, the own seal's earlier confirmation no longer applies. The page shows that fallback as "The latest report run isn’t available", and the build stays resolved.
- A read pass that ends with the target still unresolved counts as a failed pass, so the page shows "Try again" instead of reading again at once. An immediate re-read happens only when a refusal arrived during the pass. The harness bounds manifest reads per step. A composite action covers the refused-export-with-fallback sequence, and the old loop hangs the harness.
- A successful, complete discovery with no run clears the previous target and shows the first-report state.
- An access refusal for a specific run is never stored as an account denial. It triggers one discovery, and becomes an account denial only if that discovery still targets the refused run. A revoked grant therefore reaches the generic not-found state. This supersedes the earlier rule that applied every denial from a superseded run. Superseded authority refusals are a documented viewer residual.
- A Refresh request whose exact status was cleared by a recheck settles on a later terminal manifest instead of staying on Building.

**404 outcome:** neither this branch nor `dev` has a custom error page, so an unknown route such as `/app/does-not-exist` renders Nuxt's default 404 page. Its title is "404 - Page not found: <path> | Nuxt", and the body repeats "Page not found: <path>" with "Go back home". The report route's no-grant 404 now raises the same error as Nuxt's router for an unmatched path: status 404, non-fatal, `Page not found: <path>`, with the path as data. Its title and body therefore match an unknown route at the same path. The "Budds" title applies only to the neutral pre-grant shell, never to the 404. A test renders the real error page for both errors and compares title and body. It also pins Nuxt's router source, so an upstream change fails the test.

### 2026-12-02: settled requests, run refusals and legacy query wording (provisional)

**Status:** provisional, auto-accepted under the owner’s standing instruction. No copy change.

**Change:**
- A run refusal becomes an account denial only after a successful discovery that still targets the refused run. If that discovery fails, the run's data is hidden and the page shows the retryable error with "Try again". A repeated refusal of the same run shows the same error, and "Try again" confirms again from the start.
- A Refresh request decides the display target only while it is unresolved or not yet listed, or until a complete listing arrives after it has settled. After that, the listing decides: a complete listing with no run gives the first-report state, whether or not a Refresh came earlier. The model-based harness oracle follows the same rule.
- A replacement is recorded only while the Refresh is unresolved. A Refresh is resolved when its own run, or the replacement it recorded, seals or ends. A newer report that appears after the Refresh settled is ordinary discovery and gets no "replaced" announcement.
- "Try again" from a suspended session goes through the same recheck gate as the automatic recheck, so no action unlocks until its discovery and reads have settled.
- A `disabled` manifest is an authority fact only. It no longer replaces a run's stored status, so a run's real status survives a capability flicker.
- The model-based harness enforces its read budget when each call is issued. Once a step exceeds the budget, it records the seed and step, holds every further response and fails the test, so a read loop fails within the timeout instead of hanging. It also covers "Try again" from a suspended session.
- The C1.4 contract now says, in its auditing section, error table and error paragraph alike: while reports are off, the three legacy queries throw `dev`'s original uncoded errors; while reports are on, their refusals may carry the report refusal codes; and they aren't part of the audited endpoints' contract. The code is unchanged.

### 2026-12-02: settled replacements and unconfirmable seals (provisional)

**Status:** provisional, auto-accepted under the owner’s standing instruction. No copy change.

**Change:**
- A replaced Refresh settles when its replacement resolves, whether it sealed or ended. After that the request never claims another run, and later complete listings decide the target. A complete empty listing then gives the first-report state with Export off.
- Each page announcement from a Refresh is spoken once per Refresh. If an action announcement replaces it, it isn't spoken again when the view settles back.
- When the listing decides the target and comes back incomplete, it can't confirm the shown seal. The page then shows that seal in the existing unconfirmed state with "Try again", and Refresh stays off until a complete listing confirms. A Refresh that still decides the target confirms its own seal. This extends the earlier incomplete-listing rule, which only covered the case where no report was shown.
- The model-based harness checks that a settled Refresh never claims another run and that its "replaced" announcement is spoken at most once.
- A refused run becomes an account denial only when the confirming discovery lists that run. If discovery lists a different run or none, the refused Refresh is dropped and the page shows what discovery lists, or the first-report state. If discovery fails, the page shows the retryable error at once, even over a build that was in progress.
- An incomplete listing that can't confirm the shown seal also shows the existing Refresh note: "Refresh waits until the report list is read in full."
- While a capability recheck runs, "Try again" is disabled and the recheck alone controls the live region. Other actions' outcomes and late Refresh acceptances don't announce until it settles. The harness checks both.
- When a session has never confirmed a grant, the first successful discovery, including one triggered by a renewed credential, counts as initial discovery rather than a grant change. The report then shows without another discovery.

### 2026-12-03: sign-in refusals hand off to the app (provisional)

**Status:** provisional, auto-accepted under the owner’s standing instruction. The page uses existing wording only.

**Change:** a `report_unauthenticated` or `report_account_deletion` refusal clears the report as before and no longer leaves a busy skeleton. The page asks the app to re-check the sign-in session (`fetchSession({ force: true })`). If the session is gone, the app's existing redirect sends protected paths to `/login`. The app has no client path for a server-side account deletion in progress, or for a sign-in session that is still valid while the report credential is refused. In those cases the page shows the neutral pre-grant shell with "Go back home" linking to `/app`, the same wording as the app's 404 page. It uses no report wording. The shell clears when a new session opens, for example after signing in again.

### 2026-12-03: unresolved listings, grant denials, once-only outcomes and the client-only status (provisional)

**Status:** provisional, auto-accepted under the owner’s standing instruction. No copy change.

**Change:**
- A listing with `isComplete: false` stays unresolved until a complete discovery succeeds, whether or not it names a run, and failed discoveries don't clear it. While the listing decides the target and is unresolved, Refresh stays off with its note. The page shows the shown seal in the unconfirmed state with "Try again", or the incomplete-list state when there is no current seal.
- A grant-scoped refusal, such as a Refresh denied with `report_access_denied`, always triggers rediscovery, and the result picks the next state. If the same grant is still listed, the denial applies to the account. A different grant becomes the active one, no grant reaches not-found, and a failed discovery shows the retryable error.
- Each Refresh outcome ("sealed", "didn't finish", "replaced") is spoken at most once across all actions. Once it has been in the live region and left it, "Try again" and the recheck announce "Checked for the latest report." instead. The harness checks this, and also that Refresh stays off while the newest listing is unresolved.

**Documented residual:** HTTP status under the client-only internal prefix is 200 for any path; the hydrated page is indistinguishable from an unknown-route 404. The report route is client-only (`ssr: false`), which is the approved architecture. Every path under `/app/learn/internal/` is served the same neutral shell with status 200, so the report URL can't be told apart from an unknown internal path, and after hydration it matches the unknown-route 404 exactly. A test checks that the report path and an unknown internal path resolve to the same client-only route rules and the same neutral shell.

### 2026-12-03: no dead ends (provisional)

**Status:** provisional, auto-accepted under the owner’s standing instruction. No new copy.

**Rule:** every settled view that isn't a success offers an in-page recovery action: "Try again", "Go back home" or "Reload". The only exceptions are the intended terminal states: not-found, denied, and the neutral signed-out shell, which offers "Go back home". A build in progress and Loading aren't settled.

**Change:**
- One pure rule, `recoveryFor`, decides recovery for every report view. A non-success view offers Refresh when Refresh is available, and otherwise "Try again". The page renders "Try again" wherever the rule asks for it, so states such as "Nothing measured yet" or "This report isn't available" with Refresh blocked are no longer dead ends.
- An incomplete listing also downgrades a readable fallback, not only the run's own seal. The fallback shows in the unconfirmed state with "Try again" instead of telling the viewer to Refresh while Refresh is off. A known build keeps being watched.
- When Convex auth finishes without a token for a signed-in account, for example after a failed token fetch, the page shows the neutral shell with "Reload the page to continue." and "Reload". That wording comes from the existing sign-in-changed state, and there is no report wording. Convex doesn't retry by itself, so Reload stays offered after connectivity returns.
- A table test checks every view the decision can produce against `recoveryFor`, and a screen-level table checks the failed, mismatch, Reload and signed-out screens. The model-based harness checks that any warning or error banner on a quiet page comes with an enabled "Try again" or Refresh.

### 2026-12-03: installed credentials, unsettled authority and announce-equals-render (provisional)

**Status:** provisional, auto-accepted under the owner’s standing instruction. No new copy.

**Change:**
- The report viewer tracks whether an installed credential is ready separately from the app's profile write. While Convex auth reports unauthenticated for a signed-in account, the viewer checks the Convex client's installed token: immediately, on reconnect, when the tab becomes visible and every five seconds. A valid installed token for the same account is enough to run discovery. The auth plugin is unchanged. The neutral Reload shell remains for the case where no valid token is installed.
- A grant-scoped refusal suspends every action at once, using the recheck gate, until its rediscovery settles. If rediscovery fails, the page shows the retryable error with "Try again" and Refresh stays off.
- On every retry path, a follow-up read or listing that fails keeps the shown seal in the unconfirmed state with "Try again".
- Credential renewal always re-reads the retained target's manifest, so an invalidated seal can't stay on screen as current. This is a fresh server check, not a viewer residual.
- A run's terminal status is kept as a fact even when a later read returns a readable fallback seal, so a finished Refresh can't return to Building. An operational read failure never outranks it.
- The announced state always matches the rendered state. "Try again" and the recheck derive their announcement only from the view on screen, and a scoped announcement drops when the view's banner changes. This replaces the 26b rule that a settled readable fallback announces "The latest report’s status couldn’t be confirmed" even when the latest run ended: the page now announces the banner it renders, "The latest report run isn’t available". The model-based harness checks that announcement and render agree, and that nothing is enabled while authority is unsettled.

### 2026-12-03: one verification attempt (provisional)

**Status:** provisional, auto-accepted under the owner’s standing instruction. No new copy.

**Rule:** a verification attempt is the only route that clears unconfirmed, suspended or latched states. Attempts are "Try again", the capability recheck, rediscovery after a grant or run refusal, credential renewal and startup discovery.
- An attempt succeeds only when discovery confirms a live grant and every follow-up read verifies. Only then does it clear the refusal latch, the refused-run record and earlier error flags, including `discoveryErrored`.
- A failed attempt always leaves the page unconfirmed with "Try again". Any seal still shown, whether the run's own or a fallback, becomes unconfirmed. A terminal outcome is shown only if the server confirmed it after the attempt started. Export and Refresh stay off until a later attempt succeeds.
- Refusal checks, renewals and the recheck hold the action gate until they settle. "Try again" holds it when it starts from a latched state. A Try again or recheck outcome finished while another check holds the gate is announced once the gate is released.
- An accepted initial discovery also clears `discoveryErrored`.
- When rediscovery switches grants and focus was inside the report, focus moves to the replacement report's heading once it renders.
- A listing records a replacement only if the Refresh hadn't been resolved by a fact issued before that listing. This uses issue order, like every other fact key, so it no longer depends on delivery timing. The harness oracle uses the same rule.
- The model-based harness adds a renewal whose manifest read fails, and checks that no terminal banner shows after a failed attempt unless the server confirmed it after that attempt.
- Once a Refresh outcome ("sealed", "didn't finish" or "replaced") has been announced, it stays settled. No later outcome is announced for that Refresh. A later incomplete listing speaks through the current state, the unconfirmed banner, and never says a successful Refresh failed.
- The report viewer starts discovery with a matching installed credential even while the app's profile write is still pending or has stalled. The auth plugin is unchanged for other pages.

### 2026-12-03: every read in an attempt, and the Export menu under the gate (provisional)

**Status:** provisional, auto-accepted under the owner’s standing instruction. No new copy.

**Change:**
- A verification attempt succeeds only when every read issued during it succeeds, including the exact status read. If any read fails, the attempt fails: the fallback shows as unconfirmed with "Try again", and Export, Copy and Refresh stay off.
- Startup discovery is an attempt too, so a failed exact read at startup now leaves Export and Refresh off with "Try again". This replaces the earlier rule that kept them on over an unconfirmed fallback.
- When the action gate closes while the Export menu is open, the menu closes and its items are disabled, so nothing can be selected while it closes. Focus moves the same way as when Export is disabled: to Refresh if it is enabled, otherwise to the heading.
- An action announcement that has left the live region is dropped, so it can't return when the page goes back to the view it was announced over.
- A renewal whose discovery has already started reads for a new target doesn't restart them, so each manifest is read once.
- The model-based harness adds a renewal whose exact status read fails. It checks that the attempt fails, that Export and Refresh stay off, and that "Try again" is offered unless a build is in progress.

### 2026-12-03: a pending attempt never weakens the view, unverified builds and portal focus (provisional)

**Status:** provisional, auto-accepted under the owner’s standing instruction. No new copy.

**Change:**
- An earlier failed attempt, suspension or latch keeps controlling the view until a later attempt succeeds. While that attempt is pending, the page shows only the seal that was on screen when it started, still as unconfirmed. It shows no terminal outcome and no newly read seal, and a held suspension or failed recheck stays in place. Starting an attempt no longer clears the earlier failure.
- Every read needed to verify the target must succeed during the attempt, including the exact status read (as in 32a), before the latch clears or a terminal outcome shows.
- After a failed attempt, a known build no longer hides recovery. The page shows the unconfirmed seal, or the error state when no seal is shown, with "Try again". The build banner moves below it, and polling continues. Export stays off.
- This replaces two earlier rules. "Try again" no longer swaps the error for Loading while it runs: the error stays on screen with "Try again" disabled, and a repeated failure is announced again when the attempt settles. A known build whose first fallback page fails at startup now shows the error state with "Try again" above the build banner, instead of the build banner alone.
- The pending hold only changes what is displayed. Verification and read scheduling use the underlying read, so a pending attempt can still succeed.
- The focus handoff on a session change also covers report-owned portals, which are tagged `data-report-portal`: the measure drawer and the Export menu. If focus was inside one, it moves to the replacement report's heading.
- The model-based harness checks that, while an attempt that started from a failure, suspension or latch is pending, the page never shows a seal as current that wasn't shown as current before, and never shows a seal when none was shown before. After a renewal whose exact read fails, it now requires "Try again" even while a build is known.

### 2026-12-03: every pending attempt holds the display and the action gate (provisional)

**Status:** provisional, auto-accepted under the owner’s standing instruction. No new copy.

**Change:**
- Every pending verification attempt holds what's on screen and closes the action gate, whatever came before it. Attempts are "Try again", the recheck, credential renewal, startup discovery and refusal recovery.
  - While an attempt is pending, the page keeps the read it showed when the attempt started. A seal that was on screen may stay as it was or show as unconfirmed. Anything else, including a newly read seal, a replacement or a terminal outcome, waits until the attempt succeeds.
  - Refresh, Export and Copy stay off until the attempt completes.
  - This extends the 32b hold, which applied only after a failed attempt, and the gate, which "Try again" closed only from a latched state.
- Every read an attempt issues belongs to it, including the exact read of a replaced Refresh, and the attempt completes only when all of them have settled. A replacement can be read in parallel, but it isn't shown as current or announced until the attempt succeeds. If any of those reads fails, the attempt fails.
- Three earlier regressions started Export, Refresh or a second "Try again" while a "Try again" was pending. They now check that those actions wait, and keep their original checks: a late read never restores an invalidated seal, the listed target is read, and server-time samples are ordered by issue.
- The model-based harness checks this whenever any attempt is pending: nothing new is shown as current, no seal appears where none was shown, and Refresh, Export and Copy are off.

### 2026-12-03: unverified fallbacks, no pointers to disabled controls, and focus after a disabled action (provisional)

**Status:** provisional, auto-accepted under the owner’s standing instruction. No new wording: banner text only drops an existing sentence while its control is off.

**Change:**
- After a failed attempt, a fallback whose cells weren't verified during that attempt shows as unconfirmed with "Try again", even when the latest run's end was confirmed during it.
- Banner text never points at a disabled control. "Refresh to build a new one.", "Refresh to build a new report." and "Refresh builds the first report…" appear only while Refresh is enabled; otherwise the banner ends at the sentence before. The model-based harness checks that any banner pointing at Refresh comes with an enabled Refresh, and that outside a pending attempt any banner saying "Try again" comes with an enabled "Try again".
- Focus recovery covers every action button that disables itself while focused: Refresh, Export and each "Try again".
  - While the action runs, focus moves to the report heading if it would otherwise be lost.
  - When the action settles, if focus is still on the page body or on that heading, it returns to the same button if it's enabled, otherwise to an enabled "Try again", otherwise it stays on the heading.
  - This replaces the earlier rule that left focus on the heading after Refresh or Export was disabled.

### 2026-12-03: held reports, sticky read failures, open Refresh outcomes and action focus (provisional)

**Status:** provisional, auto-accepted under the owner’s standing instruction. No new wording: notice text only switches between existing recovery sentences.

**Change:**
- A pending attempt keeps the report that was on screen when it started, for the whole attempt, subject to the existing authority, suspension and refusal checks. This holds even when the attempt moves to a new target. If the target changed, the held report shows as unconfirmed. The new target appears only after the attempt succeeds.
- Read failures are sticky for the life of an attempt. A later successful exact read or cycle in the same attempt no longer clears an earlier failure.
- The decision table's verification input is now `ok`, `pending` or `failed`. While verification is pending or has failed, no Refresh outcome is announced or settled, and the page announces only the warning it renders. After a later attempt succeeds, the settled outcome is announced once, for example "A newer report replaced this refresh." A failed build case still shows the unconfirmed or error state with "Try again".
- Choosing Download or Copy in the Export menu uses the same focus path as the other actions, with the Export trigger as the origin. Focus moves to the heading while the action runs, including while the clipboard write is pending, and returns to Export when it settles. This replaces the earlier rule that sent focus to Refresh when a download disabled Export.
- An Export refusal's notice picks its recovery sentence from the control that is enabled: "Refresh this report before exporting." when Refresh is enabled, "Try again in a moment." when an enabled "Try again" is on screen, and otherwise none. The harness rule that banner text never points at a disabled control now covers notices. A new harness check confirms that a pending attempt keeps the seal it started with.

### 2026-12-03: focus follows Refresh through its build, and the drawer survives renewal (provisional)

**Status:** provisional, auto-accepted under the owner’s standing instruction. No new wording.

**Change:**
- When Refresh started an accepted build, it stays the focus target while the build runs and the new report loads. Focus waits on the heading and returns to Refresh once it's enabled again, provided focus is still on the heading or the page body.
- A download chosen from the Export menu returns focus to the Export trigger when it settles, whether it succeeds or fails.
- A renewal that finds a newer run keeps the open measure drawer, its selection and its focus while the held report is shown. They're also kept after the replacement settles when it has the same measure.

### 2026-12-03: every failed read fails its attempt, view snapshots and pending Refresh outcomes (provisional)

**Status:** provisional, auto-accepted under the owner’s standing instruction. No new wording: sentences are dropped while their control is off.

**Change:**
- Any read that fails during an attempt makes that attempt fail. This covers exact, manifest, cell pages (including a refused page) and discovery, and counts failures that arrive after a read was superseded or timed out. A later success can't clear it. The model-based harness checks that an attempt during which any verifying read failed is never marked successful.
- When an attempt succeeds and a Refresh outcome hasn't been announced yet, "Try again" announces that outcome first ("The refresh didn’t finish.", "The new report sealed and is now shown." or "A newer report replaced this refresh."), and the outcome is then used up.
- A pending attempt shows a snapshot of the view and build banner that were on screen when it started: a seal, a placeholder such as the first-report state, a build, an error or an unconfirmed seal. The snapshot stays for the whole attempt unless the session is suspended, the token is unconfirmed or expired, a refusal latch holds, or the held seal is refused. Startup discovery takes no snapshot, because nothing was rendered yet.
- When the view offers an enabled "Try again" and the action's own control can't come back in that view (for example when a Refresh's polling stalls), the focus wait ends and focus moves to that "Try again".
- "Try again in a moment." appears in the unconfirmed, error and incomplete-list banners only while their "Try again" is enabled. In the "Refresh didn’t start" notices it appears only while Refresh is enabled. The harness checks every banner and notice sentence that names a control.

### 2026-12-03: an attempt reads its target only after its discovery (provisional)

**Status:** provisional, auto-accepted under the owner’s standing instruction. No new wording.

**Change:**
- An attempt runs in a fixed order:
  1. It captures the rendered view, including any error.
  2. It resets state such as a stalled build's failure count, which "Try again" does.
  3. It runs discovery. Until discovery selects the target, no manifest, exact or cell read starts, no poll runs, and a load already running stops before its next read.
  4. After selection, any load that started before the attempt is dropped, and a fresh read of the selected target begins.
- Only the attempt's own discovery, and reads issued after it for the selected target (including the exact read of a Refresh that target replaced), decide whether the attempt succeeds. Reads still in flight from before the attempt, and reads for other targets, don't count. Within that scope the 35b rule still holds: any failure is sticky.
- The model-based harness checks that an attempt issues no manifest, exact or cell read before its own discovery is delivered (unless that discovery timed out), and that every manifest or exact read is for a run that a discovery listed or a Refresh request returned.

### 2026-12-03: one common attempt path (provisional)

**Status:** provisional, auto-accepted under the owner’s standing instruction. No new wording.

**Change:**
- Every attempt (startup, "Try again", the recheck, renewal and refusal recovery) runs the same path:
  1. Capture the view.
  2. Reset the stall count. "Try again" also clears notices.
  3. Close the attempt's own selection gate.
  4. Run discovery.
  5. Open that gate.
  6. Drop any earlier load and read the selected target fresh.
- Gates belong to one attempt. A discovery opens only its own attempt's gate, and a newer attempt supersedes an older one, which can then no longer succeed.
- An attempt succeeds only if a fresh, successful read cycle of its target finished after its own selection, and nothing failed or was refused in its scope.
- Within a read cycle, the requested run's seal is paged only from a fresh exact "sealed" result in that cycle, never from a cached manifest.
- Any access refusal that arrives during an attempt fails that attempt, before anything can clear a latch.
- A listing whose discovery timed out and that arrives after a Refresh has resolved no longer records a replacement for it, so a settled Refresh is never reclaimed. Listings delivered within the deadline still follow the issue-order rule.
- The model-based harness adds a "Try again" whose read is denied, and checks that any refusal during an attempt makes it fail. Its renewal check now covers only reads in that attempt's scope.

### 2026-12-03: handshake deadline, fallback wording and confirmed build cutoffs (provisional)

**Status:** provisional, auto-accepted under the owner’s standing instruction. No new wording: a banner drops its first sentence when it doesn't apply.

**Change:**
- If a signed-in account's Convex sign-in handshake hasn't completed within 15 seconds, measured on the monotonic clock, the page shows the existing neutral "Reload the page to continue." state. The state clears if the handshake later completes.
- "An earlier sealed report for this range is shown instead." appears only when the shown seal is not the target run's own, meaning it really is a fallback. Over the run's own seal, the unconfirmed banner says only "Try again in a moment." while its "Try again" is enabled. The model-based harness checks the wording against whether the shown seal is the target's own.
- The build banner's cutoff is kept per run, from the Refresh request and from listings that name the run. A poll whose listing is incomplete, or names another run, no longer changes it. The harness checks that a run's displayed cutoff changes only when a listing confirms the new value.

### 2026-12-03: listing completeness on its own, exact-sealed paging and failed renewal discovery (provisional)

**Status:** provisional, auto-accepted under the owner’s standing instruction. No new wording.

**Change:**
- Listing completeness is tracked on its own, separately from any Refresh record. An incomplete listing always puts any shown seal in the unconfirmed state with "Try again" and keeps Refresh off, even right after a successful Refresh.
- In every read cycle, the requested run's own seal is paged only after a fresh exact read in that cycle returned "sealed". An ordinary manifest never authorises paging the requested run. If the exact read says "building" or anything else, nothing from that run is paged.
- A Refresh whose own seal can't be confirmed, for example under an incomplete listing, stays open: nothing is announced or settled, and the unconfirmed banner speaks for the page. Its outcome is announced once the seal is confirmed. This replaces the earlier rule that showed and announced a sealed Refresh as current when discovery couldn't list it.
- If the ordinary read names the requested run's own seal but no exact read has confirmed it, the cycle reads the ordinary manifest again to find a fallback, as it does after a refused page.
- When the current attempt's discovery fails before any grant has been confirmed, the session moves to the neutral retry screen, whatever happens to superseded attempts.
- The model-based harness checks that no page of the requested run is read unless an exact read in the same cycle returned "sealed", and that a session with nothing pending is never left discovering.

### 2026-12-03: settled views come from fresh facts, and every credential wait has a deadline (provisional)

**Status:** provisional, auto-accepted under the owner’s standing instruction. No new wording.

**Change:**
- The display hold applies only while an attempt is pending. Once it settles, the view comes from the latest facts.
  - A run's own cached seal is no longer shown when a newer ordinary read selected a different seal for that run, unless a newer exact read confirmed the run's own seal.
  - In that case the selected seal is shown as an unconfirmed fallback, and the actions stay gated if verification failed.
- While an attempt is pending and the target has changed since it started, the held seal shows the unconfirmed banner, never as current.
- The 15-second monotonic deadline now covers every wait for credential readiness: the first Convex handshake, and waiting for a replacement token after one expires. When that wait stalls, the page shows the existing "Reload the page to continue." state.
- The model-based harness checks that a settled page never shows a run's own cached seal after a newer ordinary read selected another seal without a newer exact confirmation, and that a pending attempt with a changed target shows its held seal as unconfirmed.

### 2026-12-03: focus through recovery, view-owned announcements and range-true fallback wording (provisional)

**Status:** provisional, auto-accepted under the owner’s standing instruction. No new wording: the unconfirmed banner drops its same-range sentence when the ranges differ.

**Change:**
- An action keeps its focus target until the whole action settles, including any recovery read that follows it, for example the manifest and page reads after a refused download. Focus stays on the heading while the page is still loading, then returns to the action's own control if it is enabled, and otherwise to an enabled "Try again".
- An announcement belongs to the view that issued it. A refusal's announcement or notice, such as "Export stopped", stays only while the page loads its replacement view. When an error or any other view settles, the earlier announcement is dropped and the new view announces itself once, through its own banner.
- An action whose outcome is skipped, because another check holds the gate or the action is no longer current, clears its pending announcement. A stale pending announcement can no longer silence later banners.
- "An earlier sealed report for this range is shown instead." appears only when the shown seal is a fallback and both its enrollment boundaries match the target's. Otherwise the unconfirmed banner keeps its title and says only "Try again in a moment.", which is existing wording.
- The model-based harness checks that whenever the error view shows, the live region says the error title (or "Checked for the latest report.") or is empty with the error banner announcing itself, and that the same-range sentence appears only when both range boundaries match.

### 2026-12-03: exact confirmation per cycle, open Refresh outcomes, incomplete-listing precedence and withdrawal as a fact (provisional)

**Status:** provisional, auto-accepted under the owner’s standing instruction. No new wording: the replacement announcement reuses "A newer report replaced this refresh."

**Change:**
- If the ordinary read names the requested run's own seal but this cycle has no exact "sealed" result, the cycle issues a fresh exact read. If that read still says "building", the build continues; that state never produces an error.
- Every refused page clears the cycle's exact confirmation, so paging the run's own seal again needs a new exact "sealed" read after the most recent refusal.
- A Refresh outcome stays open until it is announced, and Refresh stays off while it is open. If a newer verified run is shown as current before the outcome was announced, the page (or "Try again") announces "A newer report replaced this refresh." once.
- An incomplete listing takes precedence in the decision table:
  - A known build shows the unconfirmed state, or the incomplete-list placeholder, with "Try again". The build banner moves below it, and polling continues.
  - An incomplete listing also takes precedence over a replacement it names, so that replacement's outcome stays open until a complete listing confirms it.
  - "Try again" over the incomplete-list placeholder announces that state, not the build.
- Withdrawal is a reducer fact. When the target's own verified seal is withdrawn (a newer ordinary read selects another seal, or a newer ordinary or exact read reports the run ended), the fallback shows as unconfirmed with "Try again", and Export and Refresh stay off. This lasts until a later exact read confirms the withdrawal, meaning two exact reads after the seal's verification agree.
- The 15-second credential wait restarts when the signed-in account changes.
- The model-based harness checks that:
  - pages of the run's own seal follow an exact "sealed" read issued after its most recent refused page;
  - an incomplete listing offers "Try again" and keeps Refresh off;
  - a pending withdrawal keeps Export and Refresh off;
  - Refresh stays off while a Refresh outcome is unannounced.

  Its own model of withdrawal now also covers a newer ordinary selection.

### 2026-12-03: open Refresh outcomes always close, render before use, and one credential deadline (provisional)

**Status:** provisional, auto-accepted under the owner’s standing instruction. No new wording.

**Change:**
- A Refresh outcome is marked used only after the live region has rendered its text. Every attempt kind (renewal, "Try again", the recheck, polling) uses the same announcement path, so a renewal that verifies a replacement announces "A newer report replaced this refresh." before Refresh comes back.
- Every open Refresh outcome has a way to close. Once the listing is complete, verification has succeeded and nothing is building, it is announced once with existing wording:
  - "The new report sealed and is now shown." when the Refresh's own seal is displayed, including as the fallback for a newer run that failed;
  - "The refresh didn't finish." when the Refresh ended;
  - otherwise "A newer report replaced this refresh."
- A withdrawal is confirmed only by two exact reads that both report the run as unavailable after the seal's verification. An earlier "sealed" exact result never counts.
- There is one credential-readiness deadline, held by the session and keyed by account. The viewer no longer runs its own timer, so a direct account switch gives the new account the full 15 seconds.
- The model-based harness checks that once the listing is complete, verification has succeeded and nothing is pending, no Refresh outcome stays open.

### 2026-12-03: one settle rule for Refresh outcomes, a withdrawal gate that always clears, and one live banner (provisional)

**Status:** provisional, auto-accepted under the owner’s standing instruction. No new wording.

**Change:**
- **Open Refresh outcome.** It settles as soon as the listing is complete and the shown view is terminal or verified (sealed, unavailable or failed), whatever the target, including when the listed target has moved past the Refresh. It is announced once, using existing wording.
  - An incomplete listing never settles or announces it, in any incomplete-list state; the decision table drops settle and announcement for every incomplete-listing view.
  - Polling continues whenever an outcome is open or a withdrawal is pending.
- **Withdrawal gate.** A pending withdrawal always reads the run exactly, even when the ordinary read returns no seal, and keeps polling. It clears after two matching exact "unavailable" results after the seal's verification, including in the "isn't available" view with no fallback.
- **Ordinary own seal while exact says building.** If the ordinary read names the run's own seal while a newer exact read says "building", the run is still building. The page keeps the build and polling and shows no error. This replaces the earlier rule that an own sealed manifest ended Building over an earlier building exact status.
- **Focus.** A saved Refresh focus target lasts until its outcome settles. It then returns to Refresh if Refresh is enabled, or otherwise to the enabled recovery control. The shortcut to "Try again" applies only after the action itself has settled, for example when a stalled poll leaves the error view.
- **One live region per view.** Only the primary banner (the first one) has a live role. Secondary banners, such as the build banner below an unconfirmed state, have none. A notice is live only when no view banner is shown.
- **Deferred outcomes.** A deferred "Try again" or recheck outcome is released when the gate frees, whichever attempt frees it.
- **Harness.** The model-based harness checks that:
  - no Refresh outcome is announced while the listing is incomplete;
  - polling is scheduled whenever an outcome is open or a withdrawal is pending, unless the session is suspended;
  - at most one live announcement exists at a time;
  - no outcome stays open after a complete listing and successful verification (from 39a).

### 2026-12-03: a grant refusal hides the report at once, and a Refresh's own seal announces that it sealed (provisional)

**Status:** provisional, auto-accepted under the owner’s standing instruction. No new wording.

**Change:**
- Any grant refusal (`report_access_denied` on the grant) synchronously sets a refusal state and drops any held snapshot before the recovery attempt starts.
  - The page shows the neutral shell, with no report wording or cells, until a later successful attempt confirms a live grant.
  - If that recovery fails, the page shows the neutral "Couldn’t connect. Try again in a moment." screen. Its "Try again" starts a fresh session.
  - If focus was inside the report when the shell appeared, it returns to the report heading, or to that "Try again", once the page renders again.
  - The documented cache residual ends at the server's denial.
- The Refresh outcome is chosen first by whether the displayed, verified seal is the Refresh's own. If it is, the page announces "The new report sealed and is now shown.", whatever the status of a newer target. Only otherwise do the target-status outcomes apply.
- The model-based harness checks that:
  - after a grant refusal, no report cells render until a later discovery confirms a grant;
  - when the shown verified seal is the open Refresh's own, any outcome announcement is the "sealed" one.

  The harness's checks now also handle the neutral shell.

### 2026-12-03: recovery polls verify, suspension rechecks keep going, and lent focus returns to Refresh (provisional)

**Status:** provisional, auto-accepted under the owner’s standing instruction. No new wording.

**Change:**
- After a failed attempt, each poll runs as a fresh verification attempt, on the same path as "Try again". A poll that sees a complete listing, a fresh exact "sealed" read and every page clears the earlier failure, settles the open Refresh outcome and brings the controls back.
- While reports are suspended, rechecks are scheduled from the last successful discovery, not the last one attempted. A failed recheck discovery is therefore followed by bounded rechecks until one succeeds.
- When the stalled-state shortcut moves focus to "Try again", the Refresh focus target stays saved while the outcome is open. When the outcome settles and that "Try again" has gone away, focus returns to Refresh, and only falls back to the heading if no control is enabled.
- The model-based harness checks that:
  - Refresh is off whenever the session reports an open outcome;
  - a poll or recheck is scheduled whenever an outcome or withdrawal is open, including while suspended;
  - a failed attempt never outlives a later clean poll that confirms the seal.

### 2026-12-03: one account-scoped refusal gate, and exact confirmation for every paged seal (provisional)

**Status:** provisional, auto-accepted under the owner’s standing instruction. No new wording.

**Change:**
- Every access refusal from any request passes through one choke point. That includes startup, renewal, poll manifest and exact reads, pages, Refresh, Export, the recheck and "Try again".
  - The choke point synchronously drops any held snapshot and sets a refusal gate. The gate is shared across the page and the sidebar through account-scoped state.
  - If no recovery attempt is running, one starts.
  - While the gate is set, the dashboard shows the neutral shell (no cells, no report heading) and the sidebar hides the report link.
  - The gate reopens only when an attempt succeeds, meaning discovery has confirmed a live grant.
  - A failed recovery shows the neutral "Couldn’t connect. Try again in a moment." screen. A grant that is still listed after a refusal becomes the existing account denial.
- An incomplete listing now also keeps Export off, as well as Refresh, for every view.
- The exact-read requirement is keyed to the seal being paged. A seal with a refused page, whether it is the target, the Refresh's own seal or another run's fallback, is paged again only after an exact "sealed" read of that seal issued after its latest refused page. The "sealed" announcement requires the same confirmation.
- The model-based harness:
  - drives access denials from manifest, exact and page reads, Refresh and Export;
  - checks that after any refusal no cells or report heading render until a later discovery confirms a grant;
  - checks, keyed on the paged seal, that a refused seal is never paged again without a later exact "sealed" read.

### 2026-12-03: fail closed on any access refusal, epoch-owned timers, and one focus order after settling (provisional)

**Status:** provisional, auto-accepted under the owner’s standing instruction. No new wording.

**Decision:** any `report_access_denied` from any request fails closed, including one about a single run. It is treated as a grant refusal: the shared account gate is set, the snapshot is dropped, the neutral shell renders, and discovery runs again. If the grant is still live and the refusal concerned only that run, discovery reopens the dashboard as usual. This costs one extra round-trip and needs no server change. The choke point added in the previous round already does this; this entry records the decision.

**Change:**
- Every scheduled timer belongs to an attempt or a suspension epoch:
  - a recheck timer records the suspension epoch it was scheduled in;
  - it is cancelled as soon as that epoch ends or a newer suspension replaces it, and when an attempt succeeds;
  - when it fires, it does nothing unless its epoch is still current;
  - a poll timer does nothing if polling has stopped by the time it fires. Starting an attempt still cancels any pending poll.
  The credential deadline was already keyed to the account and is unchanged.
- When the focused control goes away after settling, focus moves to the first enabled action, in this order: the action's own control, Refresh, Export, the recovery control. It falls back to the heading only if none is enabled. Focus the viewer has moved elsewhere is still left alone. This replaces the earlier rule that sent focus from a refused download's failed recovery straight to the recovery control.
- A seal refused after its last verification no longer counts as the Refresh's own known seal while the ordinary read names a different seal. This matches the rule for showing a usable seal.
- The model-based harness:
  - checks that a recheck attempt only starts inside a current suspension, and that no recheck timer outlives its suspension;
  - counts run-scoped access refusals as refusals of that seal when it predicts which seal is shown.

### 2026-12-03: a refused run reopens once, then shows as unavailable; only a refused discovery is an account denial (provisional)

**Status:** provisional, auto-accepted under the owner’s standing instruction. Uses the existing "This report isn’t available" and "The latest report run isn’t available" copy and their recovery. No new wording.

**Decision:** a refusal about one run, while discovery still lists the grant, is never shown as the account denial. Showing the account denial to an account that holds a grant would misclassify the error. The account denial now comes only from a refused discovery.

**Change:**
- Each refusal still fails closed, as recorded above: the gate is set, the snapshot is dropped, the neutral shell shows, and discovery runs again.
- **First refusal of a run:** once discovery confirms the grant, the dashboard reopens normally.
- **Refused again after a later discovery confirmed the grant:** the run is closed. It shows as unavailable with the existing copy, or behind the existing banner when an earlier seal can still be shown. The session never reads that run again.
- **Refusals that belong to the same episode** are folded into it and do not count as a repeat. These are refusals of reads issued before the first refusal, and refusals that arrive before any confirming discovery has succeeded. A run that is waiting for that discovery is not read.
- **Where the memory lives:** which runs were refused or closed is kept for the page's lifetime, keyed by account, grant and run, so a session restart neither forgets a closure nor reopens the run.
- **Cost:** the first refusal costs one extra round-trip, and closing a run costs one confirming listing. Nothing loops.
- **The model-based harness:**
  - adds a `revoke_run` action, in which the server refuses every read of one run while the grant stays listed;
  - checks that the account denial appears only after a refused discovery;
  - checks that once a run has been refused, reopened by a later discovery and refused again, no further read of it is issued, so no refusal-and-reopen cycle repeats;
  - counts an attempt replaced by its reopen attempt as failed;
  - accepts an exact read of a seal that an earlier manifest named;
  - raises the per-step manifest read budget from 8 to 10 to fit the confirming listing. A loop still overruns it at once.
- **Test runs:** the focused report suites and the touched files run locally. The stock component run is left to CI.

### 2026-12-03: dark-merge bar: reports-off behaviour matches dev, and only a later discovery clears a refusal (provisional)

**Status:** provisional, auto-accepted under the owner’s standing instruction. The dark-merge bar (#642) applies: with reports off, ordinary users get dev behaviour at dev cost. Staff-dashboard states move to #643. No new wording.

**Change:**
- **Refusal gate:**
  - The shared refusal gate records the account and a point on an account-wide discovery clock. Every discovery takes a stamp when it starts.
  - Only a discovery that started after the refusal can clear the gate. A slower discovery from the page or the sidebar that started earlier, and returns during recovery, cannot restore the report link.
- **Routing with reports off:**
  - The report page is removed from the route table, and no report route rule is registered, so every URL under `/app/learn/internal/` routes as it does on dev.
  - The default "Budds" page title is also added only when reports are on.
  - With reports on, only the exact report URL is client-only. Every other internal URL keeps dev routing.
- **Convex with reports off:**
  - Every disabled branch of the report endpoints matches dev: the same discovery envelope (no `serverTime`), unwrapped errors (no structured report codes), and the same failed receipt for a cell-page digest exception.
  - `serverTime`, structured codes and operational-failure handling apply only while reports are on.
- **Auth plugin:** with reports off, ordinary sign-in and renewal schedule nothing after a token fetch and never read token claims, as on dev.
- **Every ending refusal:** every refusal code that ends access sets the shared gate for both the dashboard and the sidebar, under the same rule that only a later discovery clears it. That covers access denied, account deletion and unauthenticated.
- **Default layout:** with reports off, the layout no longer mounts the report sidebar controller, so ordinary pages run no report code and add no report state to the payload.

### 2026-12-03: an ending refusal is never stale (provisional)

**Status:** provisional, auto-accepted under the owner’s standing instruction. No new wording.

**Change:**
- **One boundary:** every RPC promise is wrapped where it is issued, by one boundary that handles refusals. That covers discovery, the manifest and exact reads, pages, Refresh and Export downloads. Its handler runs on rejection, before any supersession, staleness or attempt-ownership check in the caller. Callers only skip refusals; none of them can drop one.
- **Hide first:** for the current account, the refusal handler first sets the shared account gate and drops the held snapshot, hiding the dashboard and the sidebar. It then classifies the refusal. A refused discovery is the account denial. Account deletion and unauthenticated end the session and force a session refresh. A refused run reopens once or closes.
- **Recovery:** if no discovery has started since the refusal, the handler starts one, so the gate can only be cleared by a discovery that started after it.
- **Harness:**
  - the `refuse_superseded` action holds one discovery, manifest, exact or page call, runs two renewals so it is superseded, then refuses it with access denied, account deletion or unauthenticated;
  - the hide invariant covers all three codes. It requires no cells, no heading and the shared gate set until a discovery issued after the refusal succeeds;
  - the model times refusals by delivery, and drops a pending request when the session restarts.
- **Tests:** the discovery suite mocks `fetchSession` and asserts the forced refresh. It reproduces both ending codes from a superseded renewal discovery.
- **Contract docs:** the docs now state the exact disabled discovery envelope and the uncoded errors while reports are off.
- **Reopening:** a controller without a report transport, such as the sidebar, completes its attempt on a successful discovery. So a discovery that started after the refusal reopens the sidebar, while the dashboard still needs its full read cycle.
- **Applied everywhere:** the shared gate carries the refusal reason, and every live controller applies a newer gate itself:
  - account deletion and unauthenticated end its session;
  - access denied hides it and starts a discovery, unless one has already started since the refusal.

  This covers a refusal that arrives at a session that has already ended.
- **Harness:** `refuse_superseded` now also holds and supersedes Refresh and Export. Coverage asserts that every RPC kind was refused while superseded.
- **Tests:**
  - the Download refusal test covers `report_unauthenticated`;
  - the disabled-error loop covers `exportReportPage`;
  - the reports-off shell test compares the full payload key set with dev's fixture for `/app/learn`, under an explicit timeout.
- **Tests:**
  - the route test compares the reports-off rule table and page list against dev's;
  - the Convex tests check dev's envelope and uncoded errors on every disabled branch;
  - the auth plugin test covers reports off;
  - the discovery suite reproduces the stale sidebar discovery arriving during recovery.

### 2026-12-03: the server decides the view (#643, provisional)

**Status:** provisional, auto-accepted under the owner’s standing instruction. The approved design, wording, focus order and visual states are unchanged. Reports stay off by default, and every reports-off route, payload key, auth behaviour and Convex response matches dev.

**Change:**
- **One audited read:** the dashboard reads `readReportView`. In one transaction the server lists the grant, picks the target run, resolves the exact or fallback seal, verifies its first cell pages and returns the view to show, the sealed report, the Refresh outcome and announcement, and which actions are allowed. The client renders that, continues paging with `readReportCells`, and keeps only focus, polling and the Refresh and download triggers.
- **Removed client reconciliation:** the per-run fact reducer (`reportFacts.ts`), the decision table (`reportDecision.ts`), open-outcome tracking, withdrawal confirmation, exact-read ordering and recheck timers are gone. The client sends its open Refresh run, and the server settles it as building, sealed, replaced or not finished.
- **Round 42b:** a Refresh whose run closed without sealing reads as not finished on the next read. The building banner clears, Refresh comes back and polling stops.
- **#673:**
  - every read confirms the refusal gate with its own start stamp;
  - a refusal elsewhere always rereads a session that already shows a report, so an earlier read can never hold the gate;
  - there is no client request status to strand;
  - the denial watcher runs before the refusal watcher, which ignores denied accounts and the session's own refusal.
- **Clocks:** the server time in each response anchors the session clock at the moment the response arrives, so a cutoff can't run ahead of the server. Grant expiry hides the report at once while the next read runs. A token that is already expired hides the report without a read.
- **Grant loss:** only a session that loses a grant it was showing tells the other controller to reread. Two controllers that both have no grant no longer reread each other.
- **#676:** with reports off, the default layout loads the sidebar item lazily, and the page limit is computed on first use, so ordinary pages don’t load the report controller or schemas.
- **Stage A round 1:**
  - **Refresh outcomes:**
    - a Refresh whose run left the approval still settles as not finished;
    - its own seal settles as sealed even while a newer run builds;
    - unverified pages never announce a build;
    - a replacement needs a run created after the Refresh.
  - **Expiry:**
    - an expired token that isn’t renewed offers Reload after the handshake deadline;
    - a renewal keeps the report hidden until the new read commits;
    - a read whose grant has already expired rereads once, then shows the retry state.
  - **Polling and focus:** a failed read right after Refresh is accepted keeps polling. When reads stall, focus moves to Try again.
  - **Try again:** it announces the server’s outcome for an open Refresh.
  - **Refresh receipts:** a disabled Refresh receipt rereads the view.
  - **Export:** it stops when Refresh starts or the grant or token expires.
  - **Notices:** a notice clears when a build starts.
  - **Refusals:** one that arrives after its session ended still sets the shared gate.

Contrast of muted labels, including the versions panel, is tracked in [#633](https://github.com/wescodess/budds/issues/633) and is unchanged here.

### 2026-12-05: report-level synthetic-evidence marker restores the Synthetic chip (#627)

**Reason:** [#627](https://github.com/wescodess/budds/issues/627) adds a cohort-level `syntheticEvidence?: boolean` marker to sealed v3 manifests, fixed across enrollment ranges for the same cohort state, with its viewer residual documented in `docs/plans/learn-v2-c1-public-api-contract.md`.

**Change:**
- When `manifest.syntheticEvidence === true`, the dashboard restores the approved dashed "Synthetic" chip (`baseline-synthetic-chip`) on every measure tile and cell drawer stratum, restores the approved warning banner ("Synthetic evidence only"), omits the provenance-unknown note, and records `Evidence provenance: synthetic` in the versions panel.
- When `manifest.syntheticEvidence === false`, the dashboard omits the provenance-unknown note, omits the "Synthetic" chip and banner, and records `Evidence provenance: live` in the versions panel.
- When `manifest.syntheticEvidence` is omitted (older sealed v3 reports sealed before #627), the dashboard keeps the page-level provenance-unknown note and records `Evidence provenance: unknown`.
