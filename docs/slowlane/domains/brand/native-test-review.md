# Independent native concurrency test review

Reviewer `/root/final_backend_review`, retained independent dispatch `gpt-6.1-sol`, reasoning `medium`, 2026-10-25 UTC. Author of the test addition is the coordinator-assigned `gpt-6-luna` high worker. Repository HEAD `2c2942778dc8677e46ba41c8462d51193f33e45d`; reviewed working-tree hashes are below. Scope: new `native-postgres-concurrency.test.ts` and related implementation-status evidence statements. No production or test source was edited by this reviewer; this report is the sole write.

**Gate: PASS for the test addition, with two nonblocking evidence limitations below. No P0/P1/P2 finding. This is not a native test pass or satisfaction of the native integration gate.** The previously approved backend production manifest is unchanged by this test addition.

## Assessment

The suite uses only explicitly named `TEST_DATABASE_URL_UNPOOLED`/`TEST_DATABASE_URL`; it does not fall back to production `DATABASE_URL`. A random generated identifier scopes an independent schema. The administrative connection has max one, creates the required Identity workspace FK fixture, applies the canonical `apps/web/drizzle/0003_brand.sql`, and returns to public before dropping only its generated schema. The two repository pools each allow two connections; the separate administrative client permits one additional connection. Every repository connection receives the schema in startup URL options, avoiding the single-connection SET search_path mistake with pooled clients. No secrets are logged. The coordinator must still supply a verified disposable native test database; the test cannot itself establish the operational identity of that URL.

Separate pools launch both commands concurrently and assertions inspect committed persisted state. The same-key case verifies exactly one nonreplay plus one replay, matching revision and one durable receipt. Distinct-workspace rule/product cases seed nine/23 records, submit distinct same-revision commands and require one success, one rejection, exactly ten/24 persisted active records and one revision increment. These are meaningful integration checks for duplicate command serialization, aggregate revision fencing and final cap invariants. They exercise repository transactions directly, not Identity route authorization/audit or Creative revocation concurrency; existing tests and retained integration gates cover those separate concerns.

A missing test URL skips the suite. With a URL, it reads server version and skips all three cases on PGlite/Emscripten/WASM before creating a schema. Native setup failures fail rather than silently skip. Cleanup closes both repository clients and drops the random schema after the suite. Implementation status correctly states that the three embedded skips are not native evidence and leaves native multi-connection verification as a release gate.

## Nonblocking recommendations

| ID | Priority | Observation |
|---|---|---|
| BR-NATIVE-TEST-1 | P3 | Promise.all dispatches work through independent pools but does not synchronize both transactions at a known server barrier. Scheduling can serialize their relevant sections even in a native run. A controlled database barrier with observed waiting backend sessions would make lock-collision evidence deterministic; current results should be described as concurrent command dispatch and persisted invariant checks, not proof that a specific lock wait occurred. |
| BR-NATIVE-TEST-2 | P3 | The cap races assert one rejection but do not assert its error category. Assert the loser is the expected Brand revision conflict (409), so an unrelated connection/SQL failure cannot satisfy that portion of the test. Final count/revision assertions still protect the committed-state invariants. |

Neither observation changes production correctness or makes the suite unsafe to run on the authorized isolated native database. They limit how strongly a future pass should be described.

## Verification executed

Ran only the new file through the embedded harness:

```text
node /workspace/scratch/5f6d83cf0414/run-brand-pglite.mjs pnpm --filter @repo/web exec vitest run src/modules/brand/infrastructure/native-postgres-concurrency.test.ts --no-file-parallelism
```

Result: **3 skipped, file completed, exit 0**. This confirms the embedded-runtime guard; zero native race cases were executed by this reviewer. The worker reported the full embedded suite with 57 passes and three native-only skips plus successful TypeScript/Biome checks; this report does not relabel that report as independent native execution. Root native execution remains pending.

## Source provenance

SHA-256 relative to repository root; canonical migration/repository hashes provide test-target context, not new production approval.

```text
0b30f0733b2caf0f3d162c499ee887f668a5f3fc8aa2ad5244e18c900366c06b  apps/web/src/modules/brand/infrastructure/native-postgres-concurrency.test.ts
59d6254d50199d458425763d952388f03379055873c7b2d9ddf603c58be8e19c  docs/slowlane/domains/brand/implementation-status.md
0e52dd190976ce63e101268000c44d3a55d92d1a5032f973935028eae57399ea  apps/web/drizzle/0003_brand.sql
6734a4706c706f7fc5a346f2c4b9c1c3ffa2854fd21e991e8a487ca6d48549ef  apps/web/src/modules/brand/infrastructure/drizzle-brand-repository.ts
```

## Test hardening recheck — controlling snapshot

Same independent reviewer `/root/final_backend_review`, `gpt-6.1-sol` medium dispatch, 2026-10-25 UTC. **PASS retained for the test addition. BR-NATIVE-TEST-2 is resolved:** both cap cases call `expectOneConflict`, which requires exactly one fulfilled result and one rejected result, and asserts the loser is an actual `BrandError` with code `conflict` and status 409. An unrelated SQL/transport rejection can no longer satisfy this expectation. The same-key case continues to require both fulfillment results, one commit/one replay, revision one and one receipt. No production source change was included.

BR-NATIVE-TEST-1 remains a nonblocking P3 evidence limitation: independent-pool concurrent dispatch does not guarantee overlap at a specific database instruction. Implementation status now states this explicitly, rather than claiming deterministic barrier evidence. It also attributes the older native PostgreSQL 18.6 57-test/9-file run at checkpoint `80d2565` to the coordinator and explicitly excludes the new three race cases from that run. This reviewer did not execute or independently attest that native run. New race execution remains pending native coordinator verification; UI merge and Creative integration are outside this approval.

Source-only recheck; no unnecessary full-suite rerun. Worker reported TypeScript success and the dedicated embedded run with three skipped cases; the independent skip-path execution earlier in this report remains historical evidence. The following hashes control this test-addition approval and supersede the earlier test/status hashes:

```text
830ed2225c84a642dc8a3df0611b58b3d24eeca36aaf94ac239c3855b7f17140  apps/web/src/modules/brand/infrastructure/native-postgres-concurrency.test.ts
a371bbdbf9f28f2165a0fcb20f01953a318a430c91cfe895794538ddb96ed535  docs/slowlane/domains/brand/implementation-status.md
```
