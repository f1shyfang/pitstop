# Billing implementation evidence

Snapshot basis: local billing implementation after `6751fdf` plus the scoped Identity/runtime and media-quota integration. This records implementation evidence and remaining acceptance gates; it is not a completion or production-readiness claim.

## Verification

- `pnpm --filter @repo/web exec vitest run src/modules/billing --pool=threads --maxWorkers=1`: **9 files passed, 2 skipped; 40 tests passed, 2 skipped**.
- `pnpm --filter @repo/web exec tsc --noEmit --pretty false`: Billing files type-check. The whole web package remains blocked by the shared Identity source mismatch in `src/modules/users/infrastructure/drizzle-user-repository.ts:8`: nullable `email` does not satisfy the legacy `User.email: string` contract.
- Root's isolated PostgreSQL 18.6 run of `credit-ledger.postgres.integration.test.ts` with migration `0010`: **1 test passed** for independent-session insufficient-credit serialization and cross-workspace replay under stub authorization. It does not verify other native concurrency paths.
- Native media-quota PostgreSQL integration tests require an explicit `TEST_DATABASE_URL`; they were skipped in this environment. PGlite exercises the migration and service SQL, but is not evidence of PostgreSQL multi-session locking.
- No live Stripe credentials or paid provider effects were used.

## Revised review dispositions

| Finding | Disposition |
|---|---|
| R1 unauthorized purchase lookup | Fixed: validate the issued service context before evidence reads; only provider retrieval errors enter uncertainty recovery. Wrong scope/capability tests assert rejection. |
| R2 cross-workspace occupancy reconciliation | Fixed: verified allocation evidence must match immutable workspace/account scope before mutation; regression test covers a foreign allocation. |
| R3 held bytes stranded after measured growth | Fixed: settlement releases the full held reservation and accounts measured bytes; PGlite covers 10 reserved/15 measured. |
| R4 missing durable effect recovery | Partially fixed: concrete dispatcher branches cover subscription checkout, Stripe invoice processing, purchase checkout/cancel/refund and capture; bounded authenticated internal runner and lease-based outbox are wired. Purchase effects remain unavailable in default composition until trusted Provisioning origin/service-context and supplier-verifier adapters are bound. |
| R5 refund capacity not correlated to provider result | Fixed for implemented refund flow: receipt IDs are correlated to persisted effect IDs and pending capacity is released per confirmed receipt; monotonic paid/refunded counters are retained. |
| R6 referral window blocks renewals | Fixed: attribution qualification applies to first paid service only; later invoice lines use the persisted first-paid service interval. |
| R7 referral totals mix currencies/unqualified customers | Fixed in projection: totals are grouped by currency, qualified customers are distinct, and unavailable referral authority is not represented as zero-valued accounting. |
| R8 provider idempotency retention | Mitigated: Stripe calls have bounded timeout; aged ambiguous checkout creates are quarantined before Stripe's idempotency retention window. Metadata-based recovery for lost remote IDs is still absent. |
| R9 subscription intent/catalog replay | Improved: exact immutable key replay occurs before current-catalog validation; unresolved aliases are rejected. An approved plan-change/effective-boundary workflow and immutable provider price snapshot remain unimplemented. |
| R10 future paid interval/effective catalog | Fixed in entitlement and summary reads: current interval, approved catalog, and enabled time are checked. |
| R11 bounded HTTP/error contract | Fixed for Billing routes: bounded streamed JSON, strict schemas/UUIDs/integer limits, and shared Identity error mapping are applied. |
| R12 runner/network lease bounds | Partially fixed: Stripe HTTP timeout is 8 seconds and runner batch is bounded at 25. No heartbeat or overall runner time budget exists; lease-expiry fencing and multi-session runner races need more native tests. |
| R13 unbound UI and inert feedback | Fixed for owned UI paths: workspace-scoped shared API hooks feed sidebar/settings; feedback persists in the same audited workspace transaction. Portal/invoice actions remain disabled without provider binding; UI journeys were not browser-tested. |

## Provisioning manual authorization extension

The purchase protocol now requests Stripe manual capture, records `authorizedMinor` and `authorizationExpiresAt`, and recognizes only a current full-amount/current-currency authorization. `captureVerifiedPurchase` requires an issued service context, current evidence version and a trusted `verifyDeliveredOrder(tx, …)` result bound to operation/workspace/order/evidence ID before reserving the durable capture effect. It marks payment paid only after a subsequent authoritative full-amount `succeeded` retrieval. Mismatched proof and partial authorization have regression coverage.

The default runtime does not configure Provisioning's delivery-evidence verifier or derive a purchase service context through a persisted Provisioning job. Capture therefore fails closed until Provisioning binds that adapter. Exact top-level exports and supplier type alignment must be checked against the root-owned Provisioning consumer before enablement. The checkout-create/cancel/refund purchase worker also remains unbound by default.

## Scope still requiring implementation or integration

- Root-owned Publishing capacity API, export contract and its PGlite/native tests are pending; publishing quota must use the publishing meter and must not fabricate generation-credit charges.
- Creative's transaction-aware admission/credit-reservation binding and generation job correlation are still integration contracts, not a completed production adapter.
- Fuel/renewable meter allocation, debt/reversal policy, link-transfer/relink bridges, subscription upgrade/downgrade boundary handling, billing portal/invoice retrieval, and referral code creation/reversal/payout authority remain outside this implemented slice.
- Native PostgreSQL races for media quota, refund/capture, webhook replay, revocation and provider outbox leases remain unverified.
