# Billing technical specification

Author: GPT-6.1 Sol, medium reasoning, independent billing planning assignment. Status: authored after `prd-final-review.md` PASS; revised after independent Sol medium review T1–T5; awaiting re-review. No implementation authorized. Earlier Luna drafts are inputs only; this specification is independently authored from the reviewed replacement PRD and repository evidence.

Repository `f1shyfang/fastlane-proj`, program ref `MichaelF/slowlane-backend`; owned branch `MichaelF/slowlane-billing`; migration `0010`. Root dependencies below block implementation GO and capability enablement, not this planning gate.

## 1. Architecture and integration

Use the existing Next.js App Router, Clerk, Drizzle and postgres.js stack. Billing owns `apps/web/src/modules/billing/` with domain/application/infrastructure/presentation separation and `apps/web/src/app/api/billing/`. Routes compose application services through the shared composition root after root assigns edits. All financial logic is server-only. No Supabase or alternative auth/database stack.

Read repository evidence: program/brief/AGENTS and four existing UI files listed in PRD; additionally `apps/web/package.json`, `apps/web/drizzle.config.ts`, `apps/web/src/app/api/users/route.ts`. Current Drizzle configuration names only users schema; root/identity must integrate schema discovery and migration journal serially. The guessed `src/db/schema.ts` does not exist and is not a dependency. Read installed Next.js guides before implementation per AGENTS; no repository code written now.

Proposed identity contract, requiring root confirmation (names are proposals, not claims existing exports):

```ts
type WorkspaceContext = {
  actorId: string; workspaceId: string; role: 'owner' | 'member';
  membershipVersion: string; ownershipVersion: string;
};
resolveWorkspace(request, workspaceId): Promise<WorkspaceContext>;
assertBillingAdministrator(tx, actorId, billingAccountId): Promise<void>;
lockAuthorizedBillingScope(tx, context): Promise<{
  accountId: string; linkVersion: string;
}>;
```

The last operation rechecks current membership, ownership/transfer state and an active explicit link under transaction locks. Identity removal/transfer must acquire the same workspace authorization fence before committing revocation. Otherwise a prechecked request could race removal. Billing does not duplicate Clerk or invent membership tables. Root supplies the precise identity table/fence contract, errors and shared database transaction types.

## 2. Data model and database invariants

All IDs are server UUIDs, timestamps UTC timestamptz, monetary amounts integer minor units plus ISO currency, credits/meter units bigint bounded to safe serialized decimal strings. No floating-point money. Immutable commercial snapshots retain version and source hash. Financial records are not cascade-deleted with workspace/user deletion; identity references need retained identifiers/tombstones per root retention contract.

| Record | Key fields and constraints |
|---|---|
| billing_accounts | owner actor, state, financial_hold, version; one account per approved owner identity; administrator grants separate from membership |
| billing_workspace_links | workspace, account, active/suspended/closed, ownership_version; partial unique active workspace link; composite `(account_id,workspace_id,id)` key supports scoped children |
| billing_catalog_versions | immutable validated snapshot, approved_by/at, effective_at; only explicitly enabled complete offerings/actions/features |
| billing_subscriptions | account, provider/customer/subscription IDs, status, paid start/end, cancel_at_end, catalog version, last provider revision; unique provider subscription; partial unique live subscription per account (including pending/active/past_due/cancel-at-end) |
| billing_credit_lots | account, origin kind/source, grant period, units, available, reserved, captured, expired, revoked, expiry; all counters nonnegative and sum equals original units; unique economic source plus grant period |
| billing_operations | account/workspace/link, actor, action, canonical payload hash, idempotency key, quote, state, amount, job ID, evidence version, reconciliation reason; unique `(account,namespace,idempotency_key)`; job correlation unique within owning domain |
| billing_quotes | opaque ID, scope/actor, action/input hash, catalog version, units/cost, expires_at, accepted operation; immutable and single-operation use |
| billing_allocations | operation/lot, units; unique operation/lot; composite account FKs prohibit cross-account allocation |
| billing_ledger | account/workspace/operation/lot, event kind, units, source key, timestamp, metadata; append-only, unique semantic effect key; no UPDATE/DELETE through application roles |
| billing_usage_buckets | scope kind/ID, meter, period, cap snapshot, used/reserved; unique scope/meter/period; nonnegative; finite confirmed cap only |
| billing_usage_allocations | operation/bucket/units for renewable consumption only; supports atomic release/capture and original period retention |
| billing_occupancy / billing_resource_allocations | persistent scope/meter used/reserved/version with no billing-period key; unique domain/resource/meter allocation tracks pending/live/deleted, measured units, original/current funding link; nonnegative conserved counters |
| billing_adjustments | account, origin reversal, debt units/minor units with currency, resolution state; immutable entries; unique reversal effect |
| billing_checkouts | account, request hash/key, pending provider identity/status, target offer; one effective pending target transition/account, retry-safe |
| billing_provider_inbox/outbox | provider/event unique; payload digest/reference, received/processed status; outbox effect key unique, retry lease and attempts |
| billing_referrers/attributions | authorized referrer principal, opaque unique code; attribution unique referred customer, immutable first valid attribution and rule version, eligibility anchor/end |
| billing_commissions | invoice/line/service allocation/referrer/rule version, net minor amount, currency, accrued/reversed/paid states; unique economic accrual/reversal keys; do not net across currencies |
| billing_feedback | actor/account/workspace, enumerated choice, optional bounded text, request key; no false external-send status |

Ledger events represent transitions between lot buckets, not a second debit in addition to capture. A reservation moves available→reserved; capture reserved→captured; release reserved→available or expired; expiration available→expired; reversal available/expired→revoked as applicable. Materialized counters and ledger append commit together; reconciliation verifies conservation and rebuilds projections read-only before any approved repair. Financial debt is separate and cannot make available negative.

Use explicit composite FKs `(account_id, operation_id)` and `(account_id,lot_id)` on allocations/ledger. Workspace-scoped operations include original link ID even after closure. Index account/time/ID ledger pagination, pending reconciliation next-attempt, provider semantic source, period grants, active links and referrer/invoice lookups. No endpoint takes an arbitrary account ID as proof of access.

## 3. Transactions and authorization fence

Use a transaction per financial operation; lock order is workspace authorization fence (ascending ID where multiple), billing accounts (ascending UUID), links, subscriptions, operations/quotes, usage buckets (sorted meter/period/scope), credit lots (expiry then creation/ID). Referrer changes needing money locks take account locks before referral records. An operation lookup outside the transaction only discovers immutable IDs; all authority/state checks repeat after locking. Workers settlement locks originating account then operation and allocations, never acquire workspace membership locks because settlement is not a new user dispatch. No transaction performs provider network calls. Retry serialization/deadlock failures a bounded three times; retries preserve operation key and intent.

Transfer/unlink acquires identity workspace fence then old/new account locks, closes funding link and increments ownership version. New funding requires explicit owner authority; no automatic balance/customer/subscription transfer. Removed members lose read/new reservation access after revocation commits. Existing jobs can settle against original allocations via trusted service authorization; no former member read permission is recreated.

Quote: validate action inputs and current authorization/status/cap mapping; compute canonical hash and server cost, return expiry (proposed five minutes, root configurable). Reserve transaction rechecks the current membership/ownership fence and locks the account, then resolves the existing-operation branch below before new-reservation checks and bucket/lot locks. First, after current access checks, look up the account/namespace/idempotency key: compare its immutable workspace, actor, action, original quote ID and normalized input intent. Exact authorized replay returns the existing operation at its original price even after quote expiry, rate change, plan change or unlink; unlink permits only a member-safe read of the original workspace operation while membership remains valid, never new dispatch. Former members are denied. Changed intent is 409. Only if no operation exists apply the current active-link, financial-hold, subscription/catalog, quote expiry and capacity checks described above. These checks must not precede the existing-key branch. Expire only eligible available lot units, allocate plan-first earliest-expiry then extras oldest-first, reserve all required meters and funds or roll back entirely. Insert unique reserved operation and return its durable reservation identity; Creative owns its own job/outbox, and Billing creates no generation-dispatch intent. For key retry, return prior operation only when payload/scope hash matches; mismatch is 409. Network retry never creates another reservation.

Creative exclusively owns generation jobs and dispatch; Billing has no creative dispatcher or generation-dispatch outbox. To preserve T2, Creative calls Billing's `authorizeReservedDispatch(tx, context, {operationId, jobId, intentHash})` in the same shared transaction that admits its unique job and writes its own provider-delivery outbox. This is the explicit dispatch authorization linearization point. The Billing service acquires/verifies workspace fence→account→link→operation locks, rechecks initiating actor membership, ownership/link version, transfer suspension, financial hold and applicable entitlement, and atomically marks the reservation admitted with that unique job association. Root must align transaction lock ownership/order across both services. Until the identity/creative binding exists this service fails unavailable.

A Creative worker lease alone grants no authorization. If revocation wins the fence first, admission fails and the undispatched reservation releases its original holds atomically, with Creative recording canceled intent; contradictory evidence holds for reconciliation. If Creative admission wins first, later revocation preserves original settlement authority. Crash before admission requires rechecking; crash after committed admission resumes Creative's unique job/outbox with the original provider key. Billing never retries provider generation calls. Creative supplies trusted evidence for settlement/reconciliation. Billing's durable outboxes are restricted to financial/provider effects, grant scheduling and reconciliation.

## 4. Creative settlement and reconciliation

Proposed internal-only contract for root to finalize:

```ts
quoteAction(ctx, { action, inputs }): Promise<Quote>;
reserveAction(ctx, { quoteId, idempotencyKey, inputs }): Promise<Operation>;
authorizeReservedDispatch(tx, ctx, { operationId, jobId, intentHash }): Promise<Admission>;
settleOperation(serviceIdentity, {
  operationId, jobId, outcome: 'delivered' | 'failed' | 'canceled' | 'unknown',
  evidenceId, evidenceVersion, outputManifestHash?, cancellationFence?
}): Promise<Operation>;
```

Creative alone dispatches and must persist a unique operation/job association, make dispatch idempotent, durably store usable promised outputs, provide verifiable manifest/delivery evidence, and fence cancellation before asserting definitive canceled. Billing resolves evidence through a trusted repository/service; it does not trust caller strings, a public route or provider acceptance. Candidate billable actions stay disabled until this interface and prices are approved.

States: reserved→dispatching→pending→captured or released; any nonterminal state→reconciliation_hold on unknown. Definitive verified outcome may settle held state. Capture locks account/operation/allocations and atomically moves all reserved allocations to captured, commits usage and immutable evidence/ledger. Capture replay returns existing result. Definitive pre-delivery cancellation/failure releases once; expired held units become expired. Capture after subscription end is valid for original authorized work. No new entitlement is necessary for settlement.

Unknown timeout never auto-releases. A scheduled worker leases aged operations, queries authoritative job state, retries with exponential backoff, and records evidence/attempts. A one-hour age threshold alerts administrators without freeing funds; threshold configurable. Late contradictory evidence against a terminal release is quarantined, with delivery visibility fenced by creative until resolved. Resolution cannot debit new unrelated funds automatically. Authorized manual reconciliation requires evidence, reason, actor and unique adjustment key, and uses the same transition service; no direct counter edits. After capture, user cancel is not a refund.

Expiry sweeps and reservations lock account then lots; they move only available expired units. Holds retain original lot and period so expiration/renewal cannot recycle them. Released renewable fuel reservations return only to original period buckets, never current-period capacity. Persistent count/storage allocations follow §6 rather than period buckets.

## 5. Subscription/provider processing and grants

No provider selected or credentials verified. Adapter interface: create/retrieve checkout with stable key; retrieve authoritative subscription/payment/invoice; verify raw webhook signature; create portal; list invoices. Unconfigured adapter returns structured unavailable and performs no effect. Redirects use allowlisted server URLs; browser price/provider/customer IDs are ignored.

Checkout provisioning uses its own durable outbox workflow. Under account lock, current administrator validation and catalog validation, resolve any existing unresolved checkout intent first. Exact same target/normalized payload reuses it across different client keys; bind each client key to its immutable hash/intent. A changed payload under an existing key is 409. A different target while an unresolved intent or live subscription transition exists is 409 CHECKOUT_IN_PROGRESS, with no provider call; direct existing subscribers to the supported next-boundary change workflow. Create one pending intent with unique account-active-intent constraint, approved target snapshot and server-derived provider idempotency key `billing-checkout:<intentUUID>`, plus provisioning outbox, in one commit.

Worker claims lease then calls create/retrieve outside transaction with that same durable provider key. Store provider customer/session/subscription references using intent version CAS under account lock. Timeout or crash after remote success leaves the original intent unresolved: retrieve by provider key/metadata and reconcile; never mint a new intent/key or retry an un-idempotent create. A provider lacking reliable idempotent creation plus lookup cannot enable checkout. Close an intent only after authoritative failure/expiry proves no surviving payable session/subscription, or after confirmed subscription binding; releasing a lease is not closure. Before replacing an expired intent, confirm old session is unpayable and no active subscription exists. Duplicate webhook results attach via intent metadata and economic keys.

Local uniqueness cannot prevent preexisting/manual/foreign duplicate external subscriptions. Reconciliation detecting more than one puts the account in financial/reconciliation hold, disables new checkout/spend and alerts an authorized administrator; cancellation/refund requires approved provider workflow and preserves all external references. Never claim an unwanted charge was prevented merely because its local row was rejected. Test parallel same/different keys and targets, timeout, remote-success/local-crash and late webhook after apparent expiry.

Webhook route bounds raw body to 1 MiB, verifies configured signature/time tolerance before inbox persistence, deduplicates provider event ID and verifies repeated ID payload digest. A valid durable inbox write can return 2xx; worker retries processing. Invalid signatures 400; unavailable verifier 503, never success. Different event IDs representing the same invoice/grant/refund deduplicate using economic source keys.

Processing retrieves provider truth outside DB transaction, then locks account/subscription and compares monotonic revision/effective timestamps. Providers without reliable revisions use per-resource reconciliation leases and a fresh retrieval after lease acquisition; no event payload alone rolls back newer state. Contradictory/ambiguous state remains held for reconciliation. Commit normalized transition plus semantic effects; stale workers fail version compare and refetch. Unknown status denies new dispatch. Checkout completion alone is not paid activation.

Grants require verified paid entitlement periods. A monthly grant key is `(subscription, service-period-start, grant-index)` with unique lot source; outbox/inbox replay cannot duplicate it. For approved annual monthly-grant plans, anniversary dates are calculated from original UTC service anchor each month, clamping its day to month's last day (Jan 31→Feb 28/29→Mar 31), retaining time. Never add months to an already clamped date. Half-open paid intervals and authoritative effective end govern issuance; cancel-at-period-end stops renewal only and continues every approved monthly grant whose original-anchor start lies within the verified paid annual interval. Only effective termination or a verified refund/chargeback boundary restricts future eligibility according to approved policy. A partial cash refund does not implicitly terminate the entire paid interval: recompute only explicitly reversed service/grant allocations; ambiguous policy puts affected grants on reconciliation hold, never silently ends unrelated paid entitlement. Jobs backfill only confirmed eligible missed periods once. Catalog must explicitly approve expiry and annual cadence before enablement. Next-boundary upgrades/downgrades replace entitlement/cap/grant configuration only at effective period start, with no immediate proration grants.

Refund transaction locks account, affected operations and originating lots. Revoke unspent source units (including otherwise expired provenance without reducing unrelated availability); mark affected reserved units disputed and retain hold until outcome. If operation captures disputed units or source already captured, append debt adjustment and keep financial hold; if it definitively releases, revoke those returned source units directly. Track reversal target and already reversed units to prevent double reversal across partial refunds. Currency/refund-to-credit conversion uses original invoice/lot allocation and configured rounding; unknown mapping holds for reconciliation. Partial reversal of spent units blocks further spend until explicit resolution; verified reversal undo is another idempotent adjustment, never ledger deletion.

## 6. Entitlements and usage

`resolveEntitlements(context)` returns decision per capability: allowed/denied/unavailable, reason code, effective period, approved cap and workspace-safe usage projection. Implement PRD §4 status matrix centrally. A positive extra balance does not enable ended-plan execution. Unknown caps never become infinity. Overrides require signed administrative provenance/version and cannot bypass unknown provider authority.

Renewable consumption (fuel) uses period buckets. Persistent resource counts and storage use `billing_occupancy`, without a period key. Renewals create no empty occupancy bucket and reset no count/bytes. Lock persistent scopes after renewable buckets in stable scope/meter order, before credit lots. New allocations require `used + reserved + requested <= current effective approved cap`; a downgrade immediately compares the new cap against all existing occupancy. Existing over-cap resources remain readable/deletable; positive additions are denied, never erased from accounting.

Resource creation reserves occupancy and writes a domain-resource allocation/outbox atomically. Unique `(domain,resourceId,meter)` and versioned transitions pending→live→deleted ensure confirmation/retry/delete each changes counters once. Delayed creation confirms its original reservation and cannot allocate again after renewal; cancellation and confirmed deletion release only that allocation. Delete-before-create marks a tombstone and prevents late creation; contradictory late success quarantines the resource for domain reconciliation. Storage reserves bounded bytes before acceptance, commits measured bytes, releases surplus, and requires atomic extra allowance before accepting bytes above reservation. Confirmed object deletion releases actual measured bytes once; failed deletion retains occupancy.

Workspace occupancy is anchored to workspace/resource identity, independent of its funding link. Account-level aggregated occupancy includes all active linked resources plus pending allocations and is not inferred from a newly created billing period. Link/ownership changes lock workspace fence, old/new accounts and affected occupancy rows in the declared order; recompute or transfer existing occupancy under that transaction, record allocation provenance and deny the link if the target approved cap would be exceeded. Unlink does not delete workspace occupancy. Old-account pending/admitted allocations remain counted there until resolved and cannot be simultaneously spendable capacity in a new account; relink waits for these holds or carries an explicit counted bridge until resolution. Existing unlinked resources remain in workspace occupancy, and any later relink counts them before enabling creation. All cross-scope projection updates commit together. Period changes cannot reset either workspace or aggregate occupancy.

Fuel costs require approved authoritative mapping; cross-domain retries/crashes reconcile unique allocations, never independent increments. Owners see account aggregate; members see only their workspace. Test renewal, downgrade below existing occupancy, delayed create/delete, transfer/relink and in-flight bridge resolution.

## 7. Referral processing

Separate `assertReferralPrincipal` authorization. First configured valid signup attribution wins via customer unique constraint. Canonical identity checks reject self-referral; attribution token lifetime and qualification window come from approved rules, otherwise unavailable. Eligibility starts first verified paid subscription service-period start; end is original UTC calendar anniversary, Feb 29 clamped to Feb 28, half-open.

For settled subscription invoice lines, allocate net revenue after discounts across service duration intersecting eligibility. Use integer rational arithmetic and deterministic remainder allocation per invoice line; never duplicate fractional rounding across events. Exclude taxes, failed/unsettled funds, refunds/chargebacks and top-ups. Preserve currency, rate version, source interval and anchor; no rate or service allocation means reconciliation/unavailable rather than guessed commission. Partial refund references original allocation and reverses cumulatively up to its accrued amount; reversal after paid commission creates a separately auditable recovery obligation, not a fictitious unpaid payout. Payout mutation is disabled absent approved provider authority. Referrer queries return only own attribution/commission projection; no workspace membership join grants referral access.

## 8. HTTP, validation and UI contracts

Proposed endpoints under `/api/billing`: GET `summary`, `usage`, `ledger`, `catalog`; POST `quotes`, `reservations`, `checkouts`, `portal`, `feedback`; GET `invoices`, `operations/:id`, `referrals`; POST provider-specific `webhooks/:provider`. Link/transfer administration and settlement remain internal application services unless root assigns an authenticated admin route. No public capture/release endpoint.

Require shared authenticated workspace resolution except signature-authorized webhooks and separate referrer projection. GET summary returns member-safe projection or administrator aggregate by role, with `scope` and `asOf`; other-workspace data is never fetched then hidden in React. An authorized workspace with no active Billing link may return a separate `availability: { state: "unconfigured", reason: "workspace_billing_unconfigured" }` summary: workspace scope, null plan and credits, and the five known capabilities marked unavailable with that reason. This projection contains no account/link identifiers, hold, financial values, or provider data and uses the same reason for owners and members. It is resolved under the current Identity membership and workspace lock in the same transaction as the summary read. It does not change first-owner bootstrap or explicit linking. Other paths continue to return their existing `CONFIGURATION_UNAVAILABLE` error for an unlinked workspace.

Configured summaries add `availability: { state: "configured" }` to the current projection. This means a funding relationship was resolved; it does not imply an active paid subscription or allowed capabilities. Existing errors remain unchanged: `CONFIGURATION_UNAVAILABLE` maps to HTTP 503, reconciliation errors remain errors, and unexpected failures remain HTTP 500. Bound JSON inputs 32 KiB, IDs strict UUID, action allowlist, idempotency header 16–128 safe characters, feedback enum and text ≤2000, page limit 1–100 with opaque scoped cursor. Action-specific schemas reject unknown cost-relevant fields; quote hash uses canonical normalized inputs. Mutation routes enforce same-origin/CSRF convention from identity and reject browser-controlled actor/role/amount fields.

Proposed error envelope pending root naming: `{error:{code,message,retryable,requestId,details?}}`. Codes: UNAUTHENTICATED 401; FORBIDDEN 403; NOT_FOUND 404 for inaccessible resources; INVALID_INPUT 400; IDEMPOTENCY_CONFLICT/QUOTE_STALE 409; INSUFFICIENT_CREDITS/QUOTA_EXCEEDED 409; ENTITLEMENT_DENIED 403; CONFIGURATION_UNAVAILABLE 503; RECONCILIATION_PENDING 409; INTERNAL_ERROR 500. Details may contain current workspace-safe remaining capacity, never provider secrets or another workspace. Cache financial reads private/no-store. Logs use correlation IDs and redact raw financial/customer/referral data and secrets.

Root assigns shared edits to settings/app/extras/ui, composition root, env validation, Drizzle schema config/journal. Wire existing controls to above states; remove fixture numbers and authority copy. Only persist feedback success after server acknowledgement. Do not claim frontend integration from CRUD tests alone.

## 9. Migration, verification and remaining gates

Migration `0010` creates billing structures/indexes/constraints without fixture credits, live provider state or guessed catalog values. No inferred migration from localStorage. Root serializes journal/schema integration after identity migration. Apply and replay-test on a verified isolated database; no destructive reset or production connection. Cloud native PostgreSQL setup is blocked: binaries installed, package configuration failed at groupadd/audit; only root UID is mapped, setpriv UID 1000 fails Invalid argument, and initdb refuses root. Root's Mac test database is inaccessible here. Use PGlite optionally for deterministic PostgreSQL-engine SQL/constraint tests, explicitly not a substitute for actual concurrent-session PostgreSQL lock tests. Keep a real PostgreSQL suite requiring an explicit verified test-only URL; root runs it in isolated integration environment. No fallback to production configuration. Existing env files are not evidence of a safe target and must not be printed.

Meaningful tests: real PostgreSQL competing reservations, multi-meter atomicity, revocation race, FK isolation, double settlement, expired holds, timeout/late-cancel recovery, semantic webhook replay/reordering, partial/spent refund, annual leap/clamp grants, referral boundary/rounding/privacy and immutable key mismatch, exact reservation replay after quote expiry/catalog change, persistent occupancy renewal/downgrade, reserved→unlink→dispatch and claim-before-send crashes, annual early cancel-at-end versus effective termination/partial refund, and checkout concurrency/ambiguous creation. Adapter fixtures exercise failures without paid effects and are labeled fixtures. UI verification covers owner/member views, cross-workspace denial, unavailable/pending states and refreshed balances. Run existing Vitest, typecheck, scoped lint and build appropriate to repository setup; record actual commands/results and blocked checks. No claim of live payment/affiliate completion without separately authorized real integration evidence.

Outstanding approvals: identity fence/contracts, creative delivery/cancel contract, catalog/status/annual policies, referral policy/authority, shared file allocation and isolated database setup. Persist reviewed PRD/spec/dispositions and a Sol-authored implementation plan before root GO. Luna high implements only after GO; independent Sol medium reviews code and confirmed fixes. This document authorizes no implementation or provider effects.


## 10. Root contract freeze amendment: provisioning purchase payments

This amendment reflects latest remote program and UI ownership, independently read after initial specification PASS; it requires re-review. Generation credit settlement above remains distinct from cash purchases. Publish the following proposed exact server-only exports from `modules/billing/application/purchase-payments.ts` early and align them with Provisioning before integration:

```ts
type PurchaseBinding = { operationId: string; workspaceId: string; orderId: string;
  amountMinor: string; currency: string };
type PurchaseEvidence = PurchaseBinding & { evidenceId: string; version: number;
  state: 'pending'|'paid'|'canceled'|'partially_refunded'|'refunded'|'unknown';
  paidMinor: string; refundedMinor: string; provider: string;
  providerPaymentId: string | null; observedAt: string };
createPurchaseCheckout(serviceContext, binding: PurchaseBinding): Promise<{
  checkoutUrl: string | null; evidence: PurchaseEvidence }>;
lookupPurchasePayment(serviceContext, operationId: string): Promise<PurchaseEvidence>;
cancelPurchasePayment(serviceContext, { operationId, expectedVersion,
  requestId }): Promise<PurchaseEvidence>;
refundPurchasePayment(serviceContext, { operationId, expectedVersion,
  refundMinor, requestId }): Promise<PurchaseEvidence>;
```

Trusted serviceContext must be Identity-issued and capability-scoped to Provisioning payment operations; current workspace/order binding and owner payment authority are verified server-side before checkout, cancellation or refund. Provisioning supplies its approved immutable order quote; caller-controlled browser amounts never create a binding. Billing validates operation/order UUIDs, positive bounded minor units and approved currency, binds all five fields immutably, and rejects any mismatch under an existing operation UUID. No generation lot/ledger mutation occurs in any purchase method. Subscription single-intent constraints do not block independent purchase orders; each order/operation instead has exactly one durable unresolved purchase intent and stable provider key `purchase:<operationUUID>`. Returned checkout URL is provider allowlisted.

Add purchase-payment and purchase-effect tables with unique operation UUID, unique workspace/order binding, immutable amount/currency, monotonic evidence version, paid/refunded counters and unique request/economic-source keys. Cancellation/refund effects use durable outbox, stable effect keys and provider lookup after uncertainty. Amounts satisfy `0 <= refunded <= paid <= amount` for completed payment; unexpected excess/duplicate charges are held and recorded as provider anomalies, not hidden by constraints. Lock payment row before effect rows; no generation credit locks. Version CAS plus request-key replay precedes creating a new effect. A stale new request fails 409; exact replay returns its prior effect/evidence. Refund amount cannot exceed authoritative paid-minus-refunded-minus-pending-refunds; reserve refund capacity atomically before external call. Unknown cancellation/refund does not release this capacity or authorize another effect. Already-paid checkout cancellation cannot masquerade as refund.

Only verified provider retrieval or signature-authenticated webhook processing may advance normalized evidence; browser redirects never mark paid. Evidence is an authenticated internal service response with monotonic version and immutable binding, not a bearer browser assertion. Lookup rechecks service capability and returns persisted verified evidence plus unknown/pending reconciliation status when retrieval is ambiguous. Provisioning must match all binding fields/version and handle paid-after-cancel/refund races through its reconciliation, never infer supplier delivery from payment. Real Stripe adapter covers cash purchase checkout/payment lookup/session expiration and refund APIs using configured price/amount authority; no live effects during verification. Missing supplier/affiliate authority remains distinct from implemented payment protocol.

Tests add provisioning cross-workspace/binding tampering, same UUID different order/amount, purchase-versus-credit separation, checkout timeout recovery, paid-after-cancel, partial/concurrent refunds, duplicate/reordered evidence and unauthorized internal callers. No public purchase-payment endpoint accepts arbitrary service assertions.
