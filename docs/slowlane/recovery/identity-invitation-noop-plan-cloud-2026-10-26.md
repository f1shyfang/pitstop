# Root-central Identity invitation no-op plan — revised review decisions

Status: proposed bounded backend plan, revised 2026-10-26 for fresh independent Sol review before GO. Root moved the original untracked proposal into this recovery location before this revision; this file is the single controlling plan, amended in place. No duplicate root-docs plan is maintained.

This document is the only write in this revision. No source implementation, tests, database/provider/network operations or worker launch occurred. Proposed root-central backend work creates no Identity successor chat. The pending access-only Identity request remains unresolved; no old writer GO or new user-owned Identity chat is implied. Root must obtain fresh independent review of this exact plan before assigning a writer.

## Problem and accepted consistency model

At inspected root49 source `apps/web/src/modules/identity/application/invitations.ts:createInvitation`, an active member is detected by selecting one `users.email` match and checking its membership. That mirror contains only the primary verified Clerk address. Verified secondary addresses and duplicate local contact emails therefore defeat the intended neutral already-member no-op. This was source-confirmed, not executed.

The correction must bind trusted provider profiles to **existing Clerk subjects**, never authenticate/provision/merge/link a user by email. Normalize comparison with trim+lowercase only; accept only `verification.status === "verified"`, including secondary addresses. Do not alias-fold dots/plus addresses, trust browser claims or change membership/ownership.

Root's review decision is request-scoped trusted provider verification, matching existing invitation acceptance: verification is authoritative as of the server's bounded Clerk read; membership and owner authority are current at the final PostgreSQL transaction fence. This is not a distributed atomic commit-time Clerk verification guarantee. No schema, Actor interface or provider revision/locking protocol is invented.

## Exact four-file implementation allowlist

1. `apps/web/src/modules/identity/application/invitations.ts` — create-only orchestration/helper injection; existing accept/resend/runner behavior stays outside the correction.
2. New `apps/web/src/modules/identity/infrastructure/clerk-member-email-reader.ts` — narrow server-only real Clerk subject reader and bounded orchestration.
3. New `apps/web/src/modules/identity/application/invitation-create.test.ts` — direct actual create orchestration/regressions.
4. New `apps/web/src/modules/identity/infrastructure/clerk-member-email-reader.test.ts` — provider-shape, deadlines and concurrency regression tests.

No shared service, Billing, Actor/auth implementation/interface, schema, canonical SQL/migrations, UI, config, package or other source edits. Any necessary expansion must return for explicit review; do not silently broaden scope. Provisioning direct-evidence tests remain a separate proposal and are excluded from these four files.

## Final algorithm

1. Validate address using existing bounded rule. Enter a short existing owner-fenced workspace transaction using genuine Actor and shared helpers. Obtain the **complete ordered snapshot** of workspace membership row ID, application user ID and bound Clerk subject. Include null-subject legacy members in the snapshot. Release the DB transaction before any provider lookup.
2. Outside all DB locks/transactions, inspect every distinct non-null subject through installed `clerkClient().users.getUser(subject)`. Require exact returned profile ID, well-formed email-address/verification shape, and exact verified-address comparison. Keep only minimal subject/match information in request memory; no profile/email history, logs, audit or alternate-address response. Null-subject rows are excluded from lookup, never linked/modified, and remain part of the final snapshot comparison.
3. Apply reader limits below. Every valid no-match completion requires the complete successful scan. No arbitrary first-N cap, global email query, local mirror fallback or lookup failure treated as negative. A positive match also must not bypass the defined full-scan error policy: return only after the reader's complete bounded success, preserving one predictable availability contract.
4. Enter a second existing owner-fenced workspace mutation transaction. Reread complete ordered membership row-ID/user-ID/subject snapshot under the workspace lock and compare exact equality. This catches join/removal/rejoin/subject change, including a rejoin with a new row ID. If different, throw existing `CONFLICT`; **no automatic retry** or provider restart. Current owner loss is denied by existing authorization before mutation.
5. With stable snapshot and any verified member match, return existing neutral `{ invitation: null, outcome: "already_member" }`. Perform no token construction, invitation/attempt write, expiry cleanup, audit, resend or provider delivery. Do this before updating an expired prior invitation. Do not incidentally revoke/terminalize existing invitations.
6. With complete trusted no-match and stable snapshot, continue current pending/expiry/create/outbox/audit flow under this same workspace fence. Preserve explicit consent, duplicate pending/no implicit resend,14day expiry and delivery readiness gates. Construct token only when creation actually needs it. Never dispatch email here.

No automatic retries in client or application for this correction. A user may deliberately submit again after an actionable conflict/unavailable error. Snapshot conflict performs no write; do not retain a partial result to resume against a changed workspace.

## Reader deadline and SDK limits

Installed `@clerk/nextjs`7.9.19 exposes `clerkClient(): Promise<ClerkClient>`; installed backend3.26.1 exposes `users.getUser(subject): Promise<User>`. The installed `getUser` call has **no per-call AbortSignal, transport timeout or fetch-hook argument**. Do not invent one or claim cancellation.

Root's review decisions:

- Maximum concurrency **4** provider lookups.
- Per-lookup maximum **wait5seconds** from that lookup's start.
- Overall reader maximum **10seconds**, including client acquisition and scheduling/waiting; effective wait is the smaller of remaining overall budget and per-lookup budget.
- On any unavailable/deleted/malformed/mismatched profile or lookup failure/timeout, fail closed with existing sanitized `PROVIDER_UNAVAILABLE`. A deleted provider subject is not assumed to mean “no member”; do not auto-remove or repair it.
- At deadline/failure, stop awaiting work and stop scheduling new subjects. Observe outstanding promises/rejections to avoid unhandled rejection, and release request-owned timers/listeners. This is local wait/scheduling termination, **not transport cancellation**. Existing in-flight SDK requests may finish later.
- A late match or no-match result cannot resume orchestration, enter a DB transaction or mutate any state. Reader completion/error is latched once; request orchestration must never run from a detached promise callback.
- No automatic SDK retry configuration change or client/application retry is introduced. SDK internal transport behavior, if any, is not claimed controlled/cancelled by this reader. The reader bounds only its own wait/scheduling.

All-no-match requests now require complete provider lookup. With4 concurrent5second waits/10second overall budget, slow or large workspaces can become unavailable rather than create an invite. This deliberate fail-closed availability consequence must remain documented; do not hide it behind truncation, mirror cache, invented membership cap or unbounded retries. Missing existing Clerk backend configuration likewise yields unavailable/no write; no new credential or live provider setup is part of implementation.

## Privacy, transaction and settlement boundaries

Only authorized owner can request the workspace member-subject scan. Final transaction rechecks owner and exact membership; provider I/O never occurs under locks. Shared workspace-first mutation locking serializes this create with membership transitions. Local mirror email duplicates cannot grant or change access.

Return no member subject/user IDs, other addresses, global account existence or provider response details. Keep the already-approved PRD workspace neutral no-op response; ordinary nonmember/unknown address creation has the same response independent of whether an account exists globally. No global email enumeration endpoint/search is introduced.

Provider failure, budget expiry and snapshot mismatch make **no** invitation, attempt, audit, preference or membership writes. No-op creates no success event. Late async reader callbacks can update neither request result nor database. Null-subject legacy rows remain untouched. Existing actual Clerk profile/security/signout, preferences, shared services and provider-delivery adapter are outside scope.

## Required direct regressions — proposed, not run

Tests must call actual corrected create orchestration and inspect meaningful mutation outcomes; do not merely duplicate production predicates/SQL in a test.

- Baseline reproduction: active member mirrored primaryA, trusted verified secondaryB. Invite normalized case/space variantB. Record current pre-fix created outcome as later actual failed regression, then assert fixed no-op with no token requirement/no invitation/attempt/success audit. No execution is claimed here.
- Duplicate local primary-contact emails in both insertion orders, one nonmember and one active member; ensure subject lookup finds active member, never selects an arbitrary contact row. Null-subject same-email member remains in stable snapshot and is never queried/linked/modified.
- Verified primary/secondary match; unverified/missing/removed/wrong address and dot/plus variant do not. Returned wrong subject, malformed address/verification/profile or definite deleted subject fails `PROVIDER_UNAVAILABLE`, without exposing provider text or mutating state.
- Direct actual create flow with complete no-match retains ordinary create/pending behavior and one durable attempt; no-op before expired-prior cleanup leaves all counts/state unchanged. No provider invitation-send call occurs.
- Two-phase deferred-reader barrier changes recipient membership, row-ID rejoin, null-subject row, subject or owner between snapshots. Assert exact `CONFLICT` for changed snapshot/no auto retry, or existing authorization denial for lost owner; no writes. No provider I/O under either DB transaction.
- Reader concurrency reaches but never exceeds4. With more subjects, no new lookup starts after overall expiry/failure. Use fake timers/deferred SDK promises; measure scheduling rather than wall-clock sleeps.
- Per-lookup wait expires at5seconds; overall wait expires at10seconds even across waves/client acquisition. Assert unavailable once, timers cleaned and pending promise rejections observed. Assert no cancellation signal/transport-hook claim.
- Resolve late matching result **and** late nonmatching result after timeout; neither may resume create, open final transaction, issue a new lookup or mutate. Reject late promise too; no unhandled rejection or new visible error outcome.
- Every all-no-match path requires complete scan; one timeout/unavailable/deleted profile among otherwise negative results prevents creation. No partial-success, first-N, SDK retry or application/client auto retry is introduced.

If real SQL fixture execution is needed later, root owns a separately verified disposable Identity target and sequential schedule; never take Billing summaryDB or a running app database. Synthetic trusted Clerk adapter fixtures prove deterministic behavior, not live provider setup. This plan authorizes neither DB nor provider execution.

## Independent provisioning evidence remains separate

Direct `provisionActor` tests for concurrent subject mapping, legacy same-email preservation, absent/unverified/changing email and session/profile mismatch remain an independent test-only proposal. They are excluded from this exact four-file correction and cannot authorize Actor/schema changes. Native legacy SQL-upsert test is not relabeled as a direct `provisionActor` test.

## Gate

Fresh independent Sol review must assess these concrete snapshot/deadline/privacy/availability decisions and exact four-file allowlist. Then root may assign bounded implementation under its authorized route, followed by independent exact source/test review and focused execution receipts. Saving this plan does not start source work, close the pending access request, authorize the old writer or create another Identity successor.
