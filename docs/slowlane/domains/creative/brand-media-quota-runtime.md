# Brand media quota runtime

Interactive Brand uploads use Creative's persisted upload intent and Billing's media quota. Every quota effect re-enters Identity with the original HTTP request, obtains the current member context and uses its actual AppTx. The bridge binds the workspace, creator, upload key, declared bytes, storage key and lifecycle state before invoking Billing. Creative does not manufacture a Billing actor.

Recovery looks up reservations by their persisted upload key, including crashes before Creative saves the reservation ID. Effects execute under the exact claimed row's service lease and fence. Commit and ready publication require current membership. Cleanup can release held quota after revocation only through Billing's verified terminal reconciliation and a durable provider deletion receipt bound to that upload and current lease. Missing receipts retain the hold. Committed quota uses the verified deletion path rather than ordinary reservation release.

Production uploads require storage, a decoder, the request quota factory, Billing recovery and the terminal reconciler. Missing any dependency leaves uploads unavailable. Cleanup recovery can run without a decoder; completion requiring inspection defers until decoding is available. Generated-output quota remains disabled.

`POST /api/internal/creative/media-recovery` independently requires the `creative.jobs.run` service capability. It claims one row with a 90-second request budget under a 120-second lease. The exact path is exempt from session middleware so authenticated service requests can reach it. The [scheduled Worker](../../../../ops/brand-jobs/README.md) invokes it alongside Brand website refresh.

The real Identity/Creative/Billing integration suite runs against PGlite and isolated native PostgreSQL schemas. It covers reserve-key crash recovery, revoked-member cleanup, exact receipt binding, full request begin/finalize choreography and two-session commit/lease contention. Storage and decoding in that suite are controlled fixtures. Native success establishes database and quota behavior; live R2, decoder and browser acceptance require separate release evidence.
