# Planning Relay Billing consumer contract

Date: 5 November 2026. Design baseline: main `1d705cc32e824a0fc9598757948d417fb94542fe`. This is the approved design task for the Brand-owned Step 1.5 Planning consumer seam. It defines a public, transaction-aware consumer contract; it does not authorize a new price, paid run, migration, deployment, or direct access to Billing internals.

## Decision

Bind Planning Relay to Billing’s existing configured-action registry and original credit ledger through a narrow Planning-owned adapter and a public Billing Planning facade. Reuse `planning.relay` and its approved catalog quote. Do not create a second ledger, infer a price from provider usage, accept browser-authored quote/evidence, or let Planning query Billing tables.

The current integration has the domain registration and quote issuance but not a complete Planning consumer: `CONFIGURED_BILLING_ACTIONS` contains `planning.relay`, and `issueConfiguredActionQuoteInTransaction` returns an approved, input-bound quote. `createBillingConsumerRuntime.generation.reserve/capture/release`, however, accepts only Creative actions and Creative terminal proof. The current Planning runtime binds an unavailable port. The current relay Billing port also drops `AppTx`, service principal, claim, and typed settlement evidence. The gap is implementation work under this contract.

## Existing source contracts to preserve

- Planning’s `RelayJob` carries request/workspace/initiator, attempt ID and number, input, optional immutable Brand V2 snapshot, lease token/expiry, and provider operation ID. Planning stores `brandSnapshot`, `brandSnapshotHash`, and `brandKnowledgeRevision` on the request.
- `PlanningBillingPort.reserve` currently takes workspace/request/attempt/idempotency identifiers without a transaction and returns a reservation ID. `relay-worker.ts` reserves, then records the reservation, then marks dispatch possible in separate store calls. A crash between those steps can leave an unbound credit hold.
- The settlement outbox stores a reservation ID, capture/release/retain action, delivery reference, numeric provider units, reason, idempotency key, state, lease token/expiry, attempts, and completion time. The worker passes only reservation ID/reference/units or reservation ID/reason to Billing. Those strings are not terminal evidence.
- Billing’s configured quote requires an approved active catalog mapping, supported bounded input schema, fixed output policy, and a successful result from the existing configured-action entitlement resolver. That resolver requires a valid feature name and explicit boolean `features[feature]`; a missing mapping is unavailable and `false` is denied. Reuse this behavior; add no Planning-only feature or price default. A quote is not a reservation.
- Billing’s credit ledger reserves credits against its quote ID, canonical payload, action, and idempotency key. It owns credit lots, accounting effects, and the original operation. Planning must use it through Billing’s public adapter only.
- Billing service identity can authorize a workspace-scoped worker capability, but a worker has no Clerk session. Do not fabricate an `IdentityPrincipal`, actor, or browser session. New admission requires the genuine `planning.jobs.run` service capability and current workspace membership/role checked in the same transaction.
- Existing-effect settlement after membership removal is distinct from new dispatch. A narrow persisted-proof settlement path may complete/reconcile an original operation under genuine service capability after revocation; it cannot authorize a new quote, reservation, or provider dispatch.

## Public API proposal

Add a typed `planning` facade to `createBillingConsumerRuntime`. All methods accept the caller-owned `AppTx`; they never open a transaction. Admission methods resolve/recheck a genuine service principal through Identity’s service authorization contract and require current workspace membership. Terminal methods use the genuine `planning.jobs.run` capability plus the persisted original actor/attempt/operation binding and Planning-owned verifier; they must not require current membership for an already-created effect. They reject user-shaped or capability-mismatched principals. This split authorizes settlement of an original effect after removal without authorizing new quote, reservation, or dispatch.

```ts
type PlanningReservationRequest = {
  workspaceId: string;
  requestId: string;
  attemptId: string;
  attemptNumber: number;
  attemptFence: number;
  requestLeaseToken: string;
  requestLeaseExpiresAt: string;
  action: "planning.relay";
  quoteInputs: Record<string, unknown>;
  canonicalInputHash: string;
  brandSnapshotHash: string | null;
  brandKnowledgeRevision: number | null;
  idempotencyKey: string; // stable request + attempt identity
};

type PlanningReservation = {
  operationId: string; // original Billing operation / reservation ID
  workspaceId: string;
  requestId: string;
  attemptId: string;
  action: "planning.relay";
  catalogVersion: string;
  quoteId: string;
  inputHash: string;
  units: string; // Billing catalog units, never provider usage
  state: "reserved";
};

planning.reserveInTransaction(
  tx: AppTx,
  principal: ServicePrincipal,
  input: PlanningReservationRequest,
): Promise<PlanningReservation>;

planning.settleInTransaction(
  tx: AppTx,
  principal: ServicePrincipal,
  input: PlanningSettlementRequest,
): Promise<PlanningSettlementResult>;
```

The exact settlement DTO is a discriminated union:

```ts
type PlanningSettlementRequest = {
  workspaceId: string;
  requestId: string;
  attemptId: string;
  outboxId: string;
  reservationId: string;
  outboxLeaseToken: string;
  outboxFence: number;
  attemptFence: number;
  /** Historical dispatch claim in receipt; completed requests may have no current lease. */
  dispatchLeaseToken: string | null;
} & (
  | { outcome: "delivered"; deliveryReceiptId: string }
  | { outcome: "verified_not_dispatched"; exclusionReceiptId: string }
  | { outcome: "verified_terminal_no_delivery"; terminalReceiptId: string }
  | { outcome: "unknown" }
);

type PlanningSettlementResult =
  | { state: "captured"; operationId: string; receiptId: string }
  | { state: "released"; operationId: string; receiptId: string }
  | { state: "retained"; operationId: string; reason: "unknown" };
```

Names are proposed public API, not existing exports. The persisted Planning records—not caller arguments—remain authoritative. Billing rechecks the locator and reservation binding, then invokes this Planning-owned verifier port inside the same transaction:

```ts
type PlanningSettlementLocator = {
  workspaceId: string;
  requestId: string;
  attemptId: string;
  attemptFence: number;
  outboxId: string;
  outboxFence: number;
  outboxLeaseToken: string;
  reservationId: string;
};

type VerifiedPlanningSettlementEvidence = {
  authority: "planning_relay_receipt_v1";
  outcome:
    | "delivered"
    | "verified_not_dispatched"
    | "verified_terminal_no_delivery";
  workspaceId: string;
  requestId: string;
  attemptId: string;
  attemptFence: number;
  outboxId: string;
  outboxFence: number;
  reservationId: string;
  operationId: string;
  quoteId: string;
  action: "planning.relay";
  catalogVersion: string;
  billingUnits: string;
  originalActorId: string;
  canonicalInputHash: string;
  brandSnapshotHash: string | null;
  brandKnowledgeRevision: number | null;
  causalReceiptIds: readonly string[];
  receiptHashes: readonly string[];
  evidenceHash: string;
};

interface PlanningSettlementVerifier {
  verifyInTransaction(
    tx: AppTx,
    locator: PlanningSettlementLocator,
    principal: ServicePrincipal,
  ): Promise<VerifiedPlanningSettlementEvidence>;
}
```

The verifier locks/reloads Planning’s persisted request, attempt, outbox, and immutable receipts. Billing compares the result with the original operation/quote/hold before settlement. Completed requests can have a cleared execution lease; require a current outbox lease/fence and historical attempt/dispatch fence in the receipts, not a live request lease. A missing, expired, or superseded outbox claim cannot settle. No caller-supplied `deliveryReference`, provider `units`, `reason`, state string, timeout, or missing operation counts as proof.

### Quote and reservation behavior

1. Planning’s adapter opens one `AppTx` and calls Billing’s public `planning.reserveInTransaction` with a genuine service principal and the captured request/attempt facts.
2. Billing authorizes the current workspace member/role for this new action, locks the existing Billing account and funding scope, issues `planning.relay`’s approved quote from the server-owned catalog, and reserves via the original credit ledger. Unknown/missing price, feature, schema, entitlement, or service authorization fails unavailable/denied before dispatch. No default or test price exists.
3. After Billing locks, the Planning-owned adapter locks the Planning request, attempt, and relevant outbox rows in documented order; it rechecks current lease token/expiry, attempt identity, actor/workspace, canonical input hash, and exact Brand snapshot/hash/revision. It stores the Billing operation ID and immutable quote/action/catalog/input hashes on that attempt. Both the hold and binding commit in the same AppTx. Any mismatch rolls back both.
4. The worker may call `markDispatchPossible` only after that transaction commits and the bound operation is durably readable. Idempotent replay returns the same original operation and checks all bindings. It cannot reserve a second operation for the same request/attempt.

Gateway usage, including `billableDelivery.units`, is operational evidence only. It may be fractional and never sets Billing credits. Capture uses the original operation’s quoted catalog units and approved fixed-output rule. If the catalog does not provide a valid fixed price for the exact accepted input, Planning remains unavailable.

## Terminal evidence and settlement

Planning must append durable, immutable receipts before settlement:

- **Dispatch intent**: request, attempt, workspace, actor/initiator, captured Brand hash/revision, canonical request hash, provider/client operation reference, lease token/fence, and timestamp. This is written atomically before provider submission.
- **Dispatch exclusion**: proof tied to the request/attempt and current monotonic fence that no provider call can still execute. A failed request state, timeout, empty provider operation ID, or cancellation flag is insufficient.
- **Provider observation**: authenticated provider response identity and status bound to the dispatch/client reference, immutable provider/model version, request/input hash, and current or valid historical claim. Status alone does not prove a chargeable delivery.
- **Validated delivery**: the accepted result hash/reference and validation outcome, linked to the authenticated observation. A caller string and reported usage number are not proof.
- **Unknown outcome**: preserve the original reservation and outbox command for reconciliation. Do not release, create a fresh reservation, or retry an external side effect unless durable evidence proves the earlier effect excluded.

Billing capture reloads the original operation and quote; verifies workspace, original actor, action, quote, input hash, catalog version, immutable operation units, current outbox claim, and historical attempt/dispatch fence; then captures that exact original operation. Release requires either typed dispatch exclusion or an authenticated terminal provider observation causally bound to dispatch and proving no billable delivery can occur, with the same original binding. A generic failed status is insufficient. If there is no reliable evidence, settlement returns/records `retained` and keeps the original credit hold for reconciliation. Replays are exact, audited, idempotent, and fenced; a stale outbox token cannot finalize or rewrite a newer result.

For a current member, admission and first dispatch require current membership. Reconciliation of an already-created effect after removal uses the persisted original effect plus genuine service capability and exact verified terminal receipt; it does not re-run admission authorization or permit another dispatch. If current Identity/Billing service contracts cannot express this split, Billing returns unavailable and the hold remains.

## Transaction and lock order

For any transaction that reserves or settles Planning credits, maintain this prefix:

1. Resolve/lock the workspace and verify the service capability. For new admission/dispatch, also verify current membership. For existing-effect settlement after revocation, do not require current membership. Read-only discovery may obtain immutable account/operation/request keys but must not lock Planning rows yet.
2. Lock Billing account, then original Billing operation/quote as applicable, using the established credit-ledger helpers. Check the persisted original actor/attempt/operation binding through Billing’s narrow settlement authority; do not reuse admission authorization.
3. Invoke the Planning verifier to lock request, attempt, then settlement outbox row. Recheck the current outbox claim/fence plus historical attempt/dispatch binding and all immutable facts after lock. The verifier must not run before the Billing lock prefix.
4. Append Billing effect/audit and Planning receipt/outbox completion atomically.

Use read-only discovery before the ordered locks only when the immutable key must be found. Never hold Planning rows and then call a nested transaction or acquire Billing account/operation locks. No provider, network, or gateway call occurs under these locks.

## Persistence and compatibility

The current attempt/outbox schema does not carry the complete Billing binding or typed receipts. The next additive Planning-owned shape needs, at minimum:

- attempt: Billing operation ID, quote ID, configured action, catalog version, Billing units, canonical Billing input/hash, bound Brand snapshot hash/revision, reservation idempotency identity, and monotonic attempt fence;
- append-only receipt records for dispatch intent, exclusion, provider observation, validation/delivery, and unknown/reconciliation state, all scoped by workspace/request/attempt with hash chain or equivalent immutable causal links;
- outbox: settlement proof/receipt identity, operation ID, attempt fence, and monotonic outbox fence/lease metadata sufficient to authorize exact replay and completion;
- constraints/indexes for one original operation per attempt/action, unique receipt identity, one active outbox lease, valid state transitions, and foreign keys to request/attempt/workspace.

The integration owner assigns and authors canonical SQL plus Drizzle journal/snapshot metadata. Do not choose or write a migration number here. Upgrade is additive. Existing pending/running/unknown outbox rows have no trusted terminal proof merely because fields are absent or their state is old: preserve their holds and mark reconciliation unavailable/required. Existing successful rows are not recaptured; reconcile only if exact historical evidence can be verified. Never invent quote IDs, prices, provider receipts, exclusions, or attempts during backfill.

## Exact code ownership proposed

After independent design review, assign only these implementation files:

- **Planning:** `apps/web/src/modules/planning/application/relay-worker.ts` for one atomic reserve-and-bind command and proof-rich settlement requests; `apps/web/src/modules/planning/infrastructure/postgres-relay-store.ts` and `schema.ts` for attempt/receipt/outbox persistence and fenced replay; new `apps/web/src/modules/planning/infrastructure/billing-consumer.ts` for the Planning-owned port adapter; `relay-runtime.ts` only for binding that adapter; paired Planning adapter/store/route tests.
- **Billing public consumer seam:** `apps/web/src/modules/billing/infrastructure/consumer-runtime.ts` for a `planning` facade; `apps/web/src/modules/billing/infrastructure/identity-runtime.ts` only where service principal resolution/settlement authorization must be extended; new `apps/web/src/modules/billing/application/planning-consumer-contract.ts` for exported request, typed evidence, verifier, and result contracts; paired Billing facade tests. Reuse `issueConfiguredActionQuoteInTransaction`, the existing `creditLedger`, and `createResearchUsageBillingPort` patterns where their trust model matches. Do not edit private Billing tables from Planning.
- **Integration owner only:** canonical migration, generated schema metadata, Drizzle journal/snapshot, and source/recovery manifest. No migration number is assigned by this document.

No unrelated campaign, Relay prompt, catalog, subscription, identity policy, or quota feature is part of this contract.

## Required review and verification

Sol medium design review must pass the exact document hash before code ownership begins. After code assignment, verify the public path against real `AppTx`, genuine service principal, Identity membership/removal fence, original Billing quote/operation, Planning attempt/outbox, and current captured Brand snapshot. Do not replace the actual workflow with a mocked Billing facade in the integration acceptance suite.

Minimum native PostgreSQL/public-workflow matrix:

1. Configured quote uses the approved `planning.relay` fixed catalog price and exact canonical input/hash; missing, disabled, malformed, expired, or unauthorized catalog/action fails before dispatch and creates no successful reservation.
2. Same request/attempt/key replay returns the same operation; changed request, attempt, workspace, actor, snapshot/hash/revision, or input conflicts. Concurrent workers cannot create two holds or dispatches.
3. Crash/rollback after quote, hold, Planning binding, dispatch intent, provider submission, delivery receipt, or outbox claim preserves either a complete same-AppTx state or a fenced reconciliation hold. No orphan successful Billing hold is invisible to the attempt.
4. Current membership loss between claim and first dispatch blocks new admission/dispatch. Removal after a confirmed effect permits only verified settlement of the original operation; no fresh quote or dispatch is admitted.
5. Valid authenticated delivery captures the original operation’s catalog units and exact receipt. Provider-reported/fractional units cannot alter credits. Verified exclusion releases once. Failed/unknown status, timeout, no operation ID, missing row, or empty receipt set retains the hold.
6. Stale attempt/outbox lease/fence, foreign workspace IDs, cross-request receipts, changed Brand snapshot, untrusted evidence strings, and forged service/user principal are rejected. Exact replay succeeds without duplicate ledger/audit effects; conflicting replay is unavailable/reconciliation-required.
7. Existing pre-upgrade pending/running/unknown attempts and outboxes preserve their current credit state and cannot settle without verifiable receipts; additive migration and rerun are tested on real PostgreSQL.
8. End-to-end controlled gateway test exercises the actual public Planning workflow from saved Brand V2 capture through approved quote, persisted attempt, dispatch, and typed settlement. External gateway calls may be controlled; Planning store, Billing adapter, Identity authorization, and persistence must be real.

Passing unit tests or a source-only adapter review is not Planning BK11 acceptance. Current Clerk/browser, configured gateway, deployed workers, and production scheduling remain separate evidence gates.
