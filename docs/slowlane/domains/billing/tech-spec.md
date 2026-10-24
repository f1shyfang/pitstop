# Billing technical specification

Author: GPT-6.1 Sol, medium reasoning, independent billing planning assignment. Status: authored after `prd-final-review.md` PASS; awaiting independent Sol medium specification review. No implementation authorized. Earlier Luna drafts are inputs only; this specification is independently authored from the reviewed replacement PRD and repository evidence.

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
| billing_usage_allocations | operation/bucket/units; supports atomic release/capture and original period retention |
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

Quote: validate action inputs and current authorization/status/cap mapping; compute canonical hash and server cost, return expiry (proposed five minutes, root configurable). Reserve transaction rechecks membership fence, active link, financial hold, subscription effective period, current approved catalog, quote actor/hash/expiry, then locks buckets/lots. Expire only eligible available lot units, allocate plan-first earliest-expiry then extras oldest-first, reserve all required meters and funds or roll back entirely. Insert unique operation and outbox dispatch intent in the same commit. For key retry, return prior operation only when payload/scope hash matches; mismatch is 409. Network retry never creates another reservation.

Dispatch worker delivers a unique operation key to the domain job service and records acknowledgement idempotently. Provider/domain acceptance uncertainty moves operation to reconciliation hold; do not dispatch again without checking idempotency/recovering the original job. The outbox bridges commit-before-dispatch crashes.

## 4. Creative settlement and reconciliation

Proposed internal-only contract for root to finalize:

```ts
quoteAction(ctx, { action, inputs }): Promise<Quote>;
reserveAction(ctx, { quoteId, idempotencyKey, inputs }): Promise<Operation>;
settleOperation(serviceIdentity, {
  operationId, jobId, outcome: 'delivered' | 'failed' | 'canceled' | 'unknown',
  evidenceId, evidenceVersion, outputManifestHash?, cancellationFence?
}): Promise<Operation>;
```

Creative must persist a unique operation/job association, make dispatch idempotent, durably store usable promised outputs, provide verifiable manifest/delivery evidence, and fence cancellation before asserting definitive canceled. Billing resolves evidence through a trusted repository/service; it does not trust caller strings, a public route or provider acceptance. Candidate billable actions stay disabled until this interface and prices are approved.

States: reserved→dispatching→pending→captured or released; any nonterminal state→reconciliation_hold on unknown. Definitive verified outcome may settle held state. Capture locks account/operation/allocations and atomically moves all reserved allocations to captured, commits usage and immutable evidence/ledger. Capture replay returns existing result. Definitive pre-delivery cancellation/failure releases once; expired held units become expired. Capture after subscription end is valid for original authorized work. No new entitlement is necessary for settlement.

Unknown timeout never auto-releases. A scheduled worker leases aged operations, queries authoritative job state, retries with exponential backoff, and records evidence/attempts. A one-hour age threshold alerts administrators without freeing funds; threshold configurable. Late contradictory evidence against a terminal release is quarantined, with delivery visibility fenced by creative until resolved. Resolution cannot debit new unrelated funds automatically. Authorized manual reconciliation requires evidence, reason, actor and unique adjustment key, and uses the same transition service; no direct counter edits. After capture, user cancel is not a refund.

Expiry sweeps and reservations lock account then lots; they move only available expired units. Holds retain original lot and period so expiration/renewal cannot recycle them. Released fuel/count reservations return only to original buckets, never current-period capacity.

## 5. Subscription/provider processing and grants

No provider selected or credentials verified. Adapter interface: create/retrieve checkout with stable key; retrieve authoritative subscription/payment/invoice; verify raw webhook signature; create portal; list invoices. Unconfigured adapter returns structured unavailable and performs no effect. Redirects use allowlisted server URLs; browser price/provider/customer IDs are ignored.

Webhook route bounds raw body to 1 MiB, verifies configured signature/time tolerance before inbox persistence, deduplicates provider event ID and verifies repeated ID payload digest. A valid durable inbox write can return 2xx; worker retries processing. Invalid signatures 400; unavailable verifier 503, never success. Different event IDs representing the same invoice/grant/refund deduplicate using economic source keys.

Processing retrieves provider truth outside DB transaction, then locks account/subscription and compares monotonic revision/effective timestamps. Providers without reliable revisions use per-resource reconciliation leases and a fresh retrieval after lease acquisition; no event payload alone rolls back newer state. Contradictory/ambiguous state remains held for reconciliation. Commit normalized transition plus semantic effects; stale workers fail version compare and refetch. Unknown status denies new dispatch. Checkout completion alone is not paid activation.

Grants require verified paid entitlement periods. A monthly grant key is `(subscription, service-period-start, grant-index)` with unique lot source; outbox/inbox replay cannot duplicate it. For approved annual monthly-grant plans, anniversary dates are calculated from original UTC service anchor each month, clamping its day to month's last day (Jan 31→Feb 28/29→Mar 31), retaining time. Never add months to an already clamped date. Half-open paid intervals and authoritative effective end govern issuance; annual cancellation/refund cannot mint future grants. Jobs backfill only confirmed eligible missed periods once. Catalog must explicitly approve expiry and annual cadence before enablement. Next-boundary upgrades/downgrades replace entitlement/cap/grant configuration only at effective period start, with no immediate proration grants.

Refund transaction locks account, affected operations and originating lots. Revoke unspent source units (including otherwise expired provenance without reducing unrelated availability); mark affected reserved units disputed and retain hold until outcome. If operation captures disputed units or source already captured, append debt adjustment and keep financial hold; if it definitively releases, revoke those returned source units directly. Track reversal target and already reversed units to prevent double reversal across partial refunds. Currency/refund-to-credit conversion uses original invoice/lot allocation and configured rounding; unknown mapping holds for reconciliation. Partial reversal of spent units blocks further spend until explicit resolution; verified reversal undo is another idempotent adjustment, never ledger deletion.

## 6. Entitlements and usage

`resolveEntitlements(context)` returns decision per capability: allowed/denied/unavailable, reason code, effective period, approved cap and workspace-safe usage projection. Implement PRD §4 status matrix centrally. A positive extra balance does not enable ended-plan execution. Unknown caps never become infinity. Overrides require signed administrative provenance/version and cannot bypass unknown provider authority.

Resource count allocation reserves capacity in the same billing transaction and links an outbox operation to owning domain creation. Domain creation confirms/releases allocation idempotently. Domain deletion releases a count only after verified deletion. Storage reserves declared bounded bytes, then commits measured bytes; exceeding reservation requires a new atomic allowance before accepting additional data. Fuel costs require an approved authoritative meter mapping. Cross-domain retries and worker crashes use reconciliation, not independent increments. Owners see account aggregate; member queries filter original workspace and never return financial source rows.

## 7. Referral processing

Separate `assertReferralPrincipal` authorization. First configured valid signup attribution wins via customer unique constraint. Canonical identity checks reject self-referral; attribution token lifetime and qualification window come from approved rules, otherwise unavailable. Eligibility starts first verified paid subscription service-period start; end is original UTC calendar anniversary, Feb 29 clamped to Feb 28, half-open.

For settled subscription invoice lines, allocate net revenue after discounts across service duration intersecting eligibility. Use integer rational arithmetic and deterministic remainder allocation per invoice line; never duplicate fractional rounding across events. Exclude taxes, failed/unsettled funds, refunds/chargebacks and top-ups. Preserve currency, rate version, source interval and anchor; no rate or service allocation means reconciliation/unavailable rather than guessed commission. Partial refund references original allocation and reverses cumulatively up to its accrued amount; reversal after paid commission creates a separately auditable recovery obligation, not a fictitious unpaid payout. Payout mutation is disabled absent approved provider authority. Referrer queries return only own attribution/commission projection; no workspace membership join grants referral access.

## 8. HTTP, validation and UI contracts

Proposed endpoints under `/api/billing`: GET `summary`, `usage`, `ledger`, `catalog`; POST `quotes`, `reservations`, `checkouts`, `portal`, `feedback`; GET `invoices`, `operations/:id`, `referrals`; POST provider-specific `webhooks/:provider`. Link/transfer administration and settlement remain internal application services unless root assigns an authenticated admin route. No public capture/release endpoint.

Require shared authenticated workspace resolution except signature-authorized webhooks and separate referrer projection. GET summary returns member-safe projection or administrator aggregate by role, with `scope` and `asOf`; other-workspace data is never fetched then hidden in React. Bound JSON inputs 32 KiB, IDs strict UUID, action allowlist, idempotency header 16–128 safe characters, feedback enum and text ≤2000, page limit 1–100 with opaque scoped cursor. Action-specific schemas reject unknown cost-relevant fields; quote hash uses canonical normalized inputs. Mutation routes enforce same-origin/CSRF convention from identity and reject browser-controlled actor/role/amount fields.

Proposed error envelope pending root naming: `{error:{code,message,retryable,requestId,details?}}`. Codes: UNAUTHENTICATED 401; FORBIDDEN 403; NOT_FOUND 404 for inaccessible resources; INVALID_INPUT 400; IDEMPOTENCY_CONFLICT/QUOTE_STALE 409; INSUFFICIENT_CREDITS/QUOTA_EXCEEDED 409; ENTITLEMENT_DENIED 403; CONFIGURATION_UNAVAILABLE 503; RECONCILIATION_PENDING 409; INTERNAL_ERROR 500. Details may contain current workspace-safe remaining capacity, never provider secrets or another workspace. Cache financial reads private/no-store. Logs use correlation IDs and redact raw financial/customer/referral data and secrets.

Root assigns shared edits to settings/app/extras/ui, composition root, env validation, Drizzle schema config/journal. Wire existing controls to above states; remove fixture numbers and authority copy. Only persist feedback success after server acknowledgement. Do not claim frontend integration from CRUD tests alone.

## 9. Migration, verification and remaining gates

Migration `0010` creates billing structures/indexes/constraints without fixture credits, live provider state or guessed catalog values. No inferred migration from localStorage. Root serializes journal/schema integration after identity migration. Apply and replay-test on a verified isolated database; no destructive reset or production connection. Cloud isolated PostgreSQL is not yet available/verified; root's Mac test database is inaccessible here. Implementation must provision a permitted isolated local/branch database, verify host/database identity before migration, or report database verification blocked. Existing env files are not evidence of a safe target and must not be printed.

Meaningful tests: real PostgreSQL competing reservations, multi-meter atomicity, revocation race, FK isolation, double settlement, expired holds, timeout/late-cancel recovery, semantic webhook replay/reordering, partial/spent refund, annual leap/clamp grants, referral boundary/rounding/privacy and immutable key mismatch. Adapter fixtures exercise failures without paid effects and are labeled fixtures. UI verification covers owner/member views, cross-workspace denial, unavailable/pending states and refreshed balances. Run existing Vitest, typecheck, scoped lint and build appropriate to repository setup; record actual commands/results and blocked checks. No claim of live payment/affiliate completion without separately authorized real integration evidence.

Outstanding approvals: identity fence/contracts, creative delivery/cancel contract, catalog/status/annual policies, referral policy/authority, shared file allocation and isolated database setup. Persist reviewed PRD/spec/dispositions and a Sol-authored implementation plan before root GO. Luna high implements only after GO; independent Sol medium reviews code and confirmed fixes. This document authorizes no implementation or provider effects.
