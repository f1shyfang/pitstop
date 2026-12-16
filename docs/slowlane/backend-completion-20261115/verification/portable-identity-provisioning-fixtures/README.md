# Identity and Provisioning portable fixture repairs

The unchanged failing files reproduced5 Identity failures and7 Provisioning failures plus1 unhandled rejection. Both causes were stale test adapters/DTOs; production code remains byte-identical.

Identity now normalizes the embedded driver's raw execute envelope to the actual PostgreSQL row-array port at both database and real transaction boundaries. All genuine application enrollment/SQL/deferred relationship checks remain. Provisioning fixtures now provide the actual owner/member role, current capacity/recovery shapes and flow/account revisions. Deferred promises are settled only after asserting the real client began their request; stale-scope assertions remain. Added controls check raw execute shape and member read-only behavior, plus exact current command bodies.

Final focused run:32 passed (14 Identity+18 Provisioning),0 skipped,0 unhandled errors,5.12s. Read-only scoped Biome and whole-web `tsc --noEmit` passed. Exact commands,2 changed hashes and8 unchanged core/server hashes are in `receipt.json`. These are portable PGlite/jsdom proofs, not native/live/browser or whole-suite acceptance. Root owns the subsequent full-suite run.
