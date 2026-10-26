# Identity supplied-transaction owner provenance — proposed predecessor

Planning: GPT-6.1 Sol medium projection_final_independent_review atfe419de/69045f9. Status: independent PLAN review/root ownership required before source GO. No source/schema/financial activation.

## Exactly three NEW files

Under apps/web/src/modules/identity/application/: service-workspace-provenance.ts, service-workspace-provenance.test.ts and service-workspace-provenance.postgres.integration.test.ts. Keep existing service/context/Billing/Provisioning/HTTP/runtime files unchanged and producer unbound.

Proposed server-only requireServiceOwnerProvenanceInTransaction(tx, capability, scope) must call actual requireServiceWorkspaceInTransaction(tx,capability,scope,"owner"). That existing API verifies genuine capability, locks workspace FOR UPDATE and checks current ownership/membership. Reassert genuine capability after it returns, reread exact persisted workspace ID/version/current owner and initiator membership ID on the SAME AppTx under retained workspace lock, require exact scope/current owner/member and valid persisted version, reassert immediately before return. Return minimal frozen persisted snapshot of workspace/version/owner/initiator/member and verified purpose. Scope inputs are locators, never supplied versions/member IDs/verified flags. No custom authorizer/callback, transaction opening, writes/audit/provider calls or added lock class; existing sanitized Identity errors for inconsistent/missing rows.

Future financial admission must invoke before Payment/domain locks and retain workspace lock to its own commit. This snapshot is not a send permit, funding entitlement, job proof or reusable cross-transaction authorization. Workspace version is not a universal membership/service configuration version. Existing capability has NO expiry/issued-at/token epoch: do not invent an expired-capability guarantee. Forgery and currently disabled purposes reject; disabling scope during an actual lock wait must reject after wait. Process-local scope assertions are observations, not database-versioned atomic commit facts.

## Tests and native source

Pure tests actual producer/capability assertions, persisted-row derivation/frozen result, malformed scope/version and missing/owner/member denials, no transaction/write/financial/provider calls; label injected query evidence.

Fresh root target proposedslowlane_test_identity_provenance_20261026 at127.0.0.1:55432, strict role/owner/OID/PG180006 and separately attested server address/port/postmaster. Native fixture uses exactly canonical0000–0012 below, including actual Billing ownership-reconciliation prerequisites for existing Identity transfer APIs. Verify original bytes first; only quoted and bare public-schema qualification may be remapped into the owned unique schema, as in existing reviewed native fixtures. No other SQL transformation or source-file edits, and do not claim executed SQL is byte-identical. Use actual existing owner/member mutations and any required real Billing ownership producer; no permissive authorization or funding callback. Return for scope review if that genuine composition needs source changes outside these three files. Genuine CLI/request-issued synthetic service capability and actual Identity APIs/AppTx, rejecting outbound sentinel, bounded waits/cleanup and precise global/config restoration. Native execution needs later root grant.

Actual PG controls: valid real tuple returned; forged capability rejects before DB; disabled/nonexistent/missing membership/nonowner deny; actual ownership transfer wins observed workspace lock wait and old initiator denied/new owner gets actual new tuple; actual member removal denies removed initiator without creating impossible owner-without-member rows. Producer transaction wins first then competing actual transfer/removal blocks until its transaction ends; fresh invocation observes changed authority. Disable purpose while demonstrably blocked then release and require no snapshot. Rollback/reconstruction shows no durable producer writes. Existing Identity service behavior/tests stay intact.

Initial capture job/proof/provider/lock reconciliation, supplier facts, admission schema/send transition and customer enablement remain separate. The preserved pending access-only user-chat request is not replaced; this is a proposed internal code package, no new user-owned Identity chat.

## Exact canonical input hashes

- 0000_create_users.sql: f4e8ca04ae553b7e2407435ae3a61edfc2ce9ad1e13714ca154f1aa888ac2b3f
- 0001_sudden_salo.sql: 7379641f4d6987fe01d42c5a8bb442c5f1e3aff7f6d6878a659798a67c2ff070
- 0002_identity_foundation.sql: cb52a50fb912b3a27bdbafbb2c1a2e7ff3438acbf251e9297be91228006e7b7e
- 0003_brand.sql: 0e52dd190976ce63e101268000c44d3a55d92d1a5032f973935028eae57399ea
- 0004_intelligence.sql: 8eef9802585a35181994212b443d8600dab73682e273193461eb6e5aafddf87b
- 0005_planning.sql: 82dafd3a773dd14958eb24aae26a77ea2d84d2995b9533884d4b61e42fbb3330
- 0006_creative.sql: 562c2567c80495fbc30f1d9efdc524bcb0c11c191b8f2b45ce6e6516a4fbb749
- 0007_publishing.sql: 563edd02a52003ee51b11684d19d4467d041a9268564fe73775cd111744d06ef
- 0008_advertising.sql: 2322a57c46b5374630af7df3dab9190f1961581b0b65436180e479e69d9114f4
- 0009_performance.sql: fd28627e0d25685eb0539aacbb710c74dc213c17c4e39ebf3ce3530bce0b68b3
- 0010_billing.sql: a52acf0071196059101dbe33790f8f296f9aca9677fa8bd0148226b66bbe01ce
- 0011_provisioning.sql: 6a0656d3a7eb66df3e1650cc1e4d7875947b2d3beff4c78cdb9943f0027428fe
- 0012_billing_resource_allocation_workspace_id_unique.sql: 643fe98ad043ce2f27265403e0fc2e4dfbf09426b5f6fb7a668f5faa779a48de
