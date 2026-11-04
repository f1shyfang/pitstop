# Independent combined terminal/capacity migration review — 5 November 2026

**Verdict: PASS, bounded to integration/renumbering, the combined migration chain and affected storage/terminal regression sanity.** Reviewed clean `a97803dcef3860725b3f29cc55fc5678c49d7289` in `/Users/mf/dev/fastlane-cancel-native-20261104`, with main `972bbe41` containing merged PR95. The previous product PASS at3a4840f7 remains the product review; this report does not repeat that full review or convey CI/merge/deployment authorization.

## Integration and metadata

- Main's `0020_generated_output_terminal.sql` and `meta/0014_snapshot.json` are byte-identical to972bbe41. No applied terminal migration or terminal snapshot was replaced by the capacity snapshot.
- Capacity's formerly unapplied0020 is now `0021_pilot_competitor_archive_lineage.sql`, byte-identical to the reviewed former candidate. SHA256 remains `026ed852620a7a8796c3ff8087a0fa3cc5698a7571b3e36fb333ce66f1484991`.
- Journal has16contiguous entries idx0..15 with strictly increasing timestamps. Terminal is idx14, timestamp1793803766017; capacity is idx15, timestamp1793813400000. All16snapshot IDs are unique and `prevId` forms the correct chain. Capacity0015 differs from terminal0014 only in id/prevId; logical shape is identical, correctly representing a function-only capacity delta over the **terminal** table shape.
- Relative to current main, `pilot-schema.ts` has no capacity table-shape change. The `pilot-schema.sql` merge adds only the previously reviewed immutable-create/permanent-binding/original-creator audit branch to `billing_pilot_validate_capacity_effect`; the terminal additions remain main's. Its target function body exactly matches installed0021. Capacity repository, Intelligence handlers/runtime and shared composition are unchanged from the previously reviewed product pin.
- The expected migration-history test now includes both terminal0020 and capacity0021. No residual conflict marker or uncommitted edit was observed; `git diff --check` passed.

## Independent native Drizzle fresh/rerun rehearsal

Used only authorized PostgreSQL17.11 at127.0.0.1:55484, database `test_identitycanonical_20261105`, OID126576, role `backend_test`. Verified target identity and preinstalled vector/pgcrypto before schema work. Source files were not modified.

`readMigrationFiles({migrationsFolder:'drizzle'})` loaded the actual canonical chain and original file hashes. For each unique owned schema, only public qualifiers were retargeted and already-installed extension no-op statements omitted. Invoked the actual `db.dialect.migrate(migrations, db.session, config)` implementation used by `drizzle-orm/postgres-js/migrator` (the public wrapper does exactly readMigrationFiles followed by that call). Migration history lived in the same owned schema, never public or a shared drizzle namespace. No manual fake history rows or fallback source-schema installer was used.

Fresh schema `capacity_combined_fresh_97a339dda95a42fb98e67ee9e28cd24c`:

- Actual runner installed all16canonical migrations and recorded16history rows with the expected exact original last-file hash026ed852...f1484991.
- Actual rerun made no history or catalog change.
- Fresh catalog had714relations (including indexes and owned migration objects) and43functions.
- Installed capacity function `prosrc` exactly equals both0021's dollar-quoted body and the source SQL mirror. Body SHA256 is `c91742af975881b25c82fcc41f5538a24a7f68403e8dc2d852552244e2f7692f`.
- Own schema was dropped successfully.

## Independently populated prior15 →16 preservation and future work

Successful final rehearsal schema: `capacity_upgrade_final_2c39ee454e934a5da489232ba12445e0`. Actual runner first installed exactly the preceding15migrations, including terminal0020, and recorded15history entries.

Then populated the schema through actual application paths: genuine Identity workspace/member and explicit pilot enrollment, actual1024-byte uploaded-media hold with its private storage lineage, actual competitor create201 and normal PATCHv1→v2. Also inserted a chat record to retain ordinary preexisting domain data. Auth injection supplied only the verified test actor; production runtime/Identity/AppTx/default collectors/Billing/real handlers were retained. A standalone empty `server-only` marker shim supported Node loading; it supplied no entitlement or accounting success.

On the preceding15chain, actual current-CAS competitor archive(expectedVersion2) returned500, reproducing the predecessor guard defect without losing the edited row or its occupied slot. Before upgrade, took ordered row-JSON hashes for **every existing non-migration table**, plus full relation/column/constraint/trigger catalogs and function OID/body hashes.

Actual runner applied only0021 and recorded history row16. Assertions passed:

- Every non-migration table row/hash stayed identical across migration, including grant, permanent actor slot, initial opening header/five snapshots, all ten meter usage rows, reservations/lines, resource allocations/generations, storage effects, capacity effect/permanent mapping, original audits/receipts, uploaded media, edited competitor and chat.
- Relation, column, constraint and trigger catalogs stayed identical. All other function OIDs/bodies stayed identical. Only the intended capacity function body changed; its OID341183 stayed stable.
- A further actual runner rerun preserved all table data, catalogs and16-entry history.
- After upgrade, actual current-CAS archive succeeded200 atv3 and released its competitor occupancy.
- The preexisting storage hold was still found by the actual quota lookup. A new2048-byte hold succeeded using the ordinary current runtime. Final competitor used0/held0 and storage used0/held3072. This is executable future storage behavior, not solely a row-preservation comparison.
- Public function catalog remained unchanged. Final owned schema cleanup succeeded.

The final successful population had24nonempty tables, including two allocation generations, two reservations/lines, one storage effect, one create effect/permanent mapping and six audit rows before0021. Existing data preservation was checked across **all** tables, not just those24. The migration-history table was excluded from that equality because adding its one legitimate row is expected.

Two earlier inline harness attempts were not counted as successful upgrade evidence: one used the wrong handler name `patchCompetitor` instead of `updateCompetitor`; the next reached/passed upgrade preservation and future work but used Node strict prototype equality between postgres-js `Result` and plain Array at its final usage assertion. Both attempts' own schemas were dropped in finally. The final run corrected only the harness (real method name and normalized usage comparison), passed every assertion and cleaned up. These were reviewer harness errors, not product failures or source edits.

## Independent existing regression command

Executed under Node24.22.2 and actual pnpm:

```sh
PATH=/opt/homebrew/opt/node@24/bin:$PATH \
CREATIVE_TERMINAL_TEST_DATABASE_URL=postgresql://backend_test@127.0.0.1:55484/test_identitycanonical_20261105 \
PILOT_GENERATED_OUTPUT_TEST_DATABASE_URL=postgresql://backend_test@127.0.0.1:55484/test_identitycanonical_20261105 \
pnpm exec vitest run \
 src/lib/db/migrations.test.ts \
 src/modules/creative/infrastructure/generated-output-terminal.postgres.integration.test.ts \
 src/modules/billing/infrastructure/pilot-generated-output-quota.postgres.integration.test.ts
```

**3files,20tests passed,0skipped**,4.39s. This independently reruns the three PGlite canonical history tests plus17native terminal/generated-output tests on their own exact schemas. The generated quota suite includes populated pre-terminal hold/active-lease upgrade and stale-token rejection; terminal cases include real native credit/storage transitions, exact deletion receipt reuse, exclusion/refund, failure atomicity and original expired credit-lot settlement. Provider transports in these tests are deterministic fixture seams; no external provider call was made. Existing extensions meant their extension-if-not-exists statements made no public changes.

Read Root's recorded combined checks: six integration/collector tests,22capacity-focused tests and17terminal/generated-output tests passed. Those reports supplement but do not replace the independent native runner, populated preservation and20-test rerun above.

## Bounds

No migration/integration finding remains. This is local native-schema rehearsal of the exact canonical SQL through Drizzle's real migration engine with namespace retargeting, plus existing PGlite public-wrapper tests. It is not a hosted production migration, provider/browser acceptance, exhaustive new terminal source review or existing unavailable-grant recovery. No permanent rows outside owned temporary schemas were changed in this integration review. No public DDL/database deletion, other-worker schema change, product edit or provider operation occurred. All reviewer-owned schemas from successful and unsuccessful attempts were dropped; final worktree remains clean ata97803dc.

Root retains final CI restart/results, any subsequent migration/source delta review and PR merge gate.
