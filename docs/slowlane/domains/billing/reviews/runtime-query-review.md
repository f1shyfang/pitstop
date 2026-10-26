# Billing Identity runtime/query review

GPT-6.1 Sol medium; reviewed stable identity-runtime.ts, queries.ts and identity-runtime.test.ts during main implementation. No final billing acceptance.

Positive: reuses shared Identity requireActor/withWorkspaceMutation/guardMutation and AppTx, avoids duplicate Clerk. Current reads reacquire identity workspace fence and compare actor/membership/ownership before scoped query. Member summary withholds account balances/hold; client currently correctly accepts nullable credits (initial concern retracted). Feedback has concrete transactional insert+audit. Owner bootstrap creates no commercial balance/catalog fixtures. Tests independently rerun: **3 pass**.

Actionable findings:

1. **P1/P2 — Referral query bypasses explicit eligibility/authority and combines currencies.** runtime.referralSummary authenticates same actor, but does not assertReferralPrincipal or check configured policy/provider authority. queries.readReferralSummary returns zero when no configured code and sums commissions over all currencies without a currency dimension, reintroducing reviewed R7. Group by currency, separate qualified paid customers/signups, and return unavailable when policy/authority is absent. A code row is not full accounting authority.

2. **P2 — Summary balance includes expired available lots.** readBillingSummary sums all lot.available even when expires_at<=now; credit reserve excludes expired lots. Without a fully atomic sweep this reports funds the customer cannot spend. Filter spendable available expiry and expose expired/held provenance separately; preserve reserved expired holds.

3. **P1 integration — Account administration cannot be inferred from workspace owner role.** resolveScope active-link path checks link ownershipVersion, then returns accountId without verifying current billing-account owner/admin authority. readBillingSummary/readBillingLedger choose account-wide financial projection using context.role==='owner'. Required product contract distinguishes account administrator from workspace owner: enforce account owner/admin check under scope fence (or enforce/document same-owner invariant in link services/DB and check before projecting). Existing owner mismatch should fail unavailable, never display another owner's account finances. Ownership transfer's outdated link check is good, but does not establish account authority for all stored links.

4. **P2 privacy — Member ledger returns unsanitized metadata.** readBillingLedger filters workspace_id for member but exposes full arbitrary ledger.metadata and all event kinds. Shared member policy permits workspace usage/minimal capacity rather than financial/referral/provider details. Create explicit safe usage projection or allowlist fields/kinds for member; do not rely on all future financial writers avoiding sensitive metadata.

5. **P2 — Plan name not bound to purchased offer.** Summary selects first snapshot offer with any key and uses its name regardless of subscription's selected catalog key. Catalog containing Starter/Growth/Pro can label Pro as Starter. Persist/select immutable offer identity; current schema only catalogVersion cannot identify a plan in multi-offer snapshot. Also ensure future period/status are represented truthfully rather than claiming verified plan from raw row.

6. **P2 integration — Storage query reads alternate pool.** query entitlement/usage reads billing_occupancy storage_bytes, not billing_media_quota_usage authoritative byte holds. Root must unify pool and projections per media quota mini-review.

7. **Product/security decision — GET performs billing account/link bootstrap.** resolveWorkspace bootstraps for any authenticated owner even for catalog/usage/ledger reads, outside mutation origin guard. It creates first account/link implicitly and refuses subsequent workspace for same owner because existing account requires explicit link. Confirm root accepts first-workspace bootstrap as explicit product authority, or move bootstrap/link to guarded explicit mutation. Do not invent credits; none are seeded here.

8. **Test coverage limitation.** Tests hand-build reduced billing schema and mock shared Identity fences. They do not exercise migration constraints, real Identity adapter validation, account-owner mismatch, member financial metadata, expired balance, cross-currency referral or revocation race. Shared source copied test-only requires root integration checks; passing mocks is not final runtime proof.

Additional integration note: commercial quotes/reservations/checkout remain injected ports/fail unavailable in this runtime; main worker must supply real approved-config services. BillingHttp default loader composition and actual client request binding must be assessed at final snapshot, not inferred from createBillingIdentityRuntime alone.

## Revised narrow runtime/query gate

**Narrow runtime/query review PASS for scoped read/privacy and feedback adapter**, subject to final combined snapshot/real shared Identity and DB integration. This is not full billing acceptance or commercial workflow acceptance.

Independently reran current suite: **5 pass**. Verified concrete fixes: summary spendable available excludes expired lots and preserves reserved; scope carries persisted account owner; account-wide balances/ledger require account-owner identity rather than workspace-owner role; members receive unavailable ledger; referrals require enabled configuration plus explicit principal assertion and project currency/state separately with qualified-customer counts; shared storage projections use billing_occupancy; plan name now safely unavailable rather than incorrectly choosing first offer. Current client handles member credits:null. Root explicitly authorizes first-owner GET bootstrap as safe account/link creation with no funds/catalog, so original bootstrap decision note is closed.

Remaining integration limits: exact subscribed offer identity/plan name remains unavailable until schema/provider mapping supplies it; current tests mock Identity and build reduced tables, so final combined migration/runtime checks must use actual shared Identity exports. Commercial ports/default effect service/client composition require full review. No scoped runtime/query blocker remains from the six reviewed findings.
