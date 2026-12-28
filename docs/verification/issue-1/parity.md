# Creative migration evidence through 0065

[Issue #361](https://github.com/f1shyfang/pitstop/issues/361) · CREATIVE-S0A · [integrated source 47edc369](https://github.com/f1shyfang/pitstop/tree/47edc369ac1b9eb4e64b4ba17a2348d14ec7da1f)

The native comparison found **zero unexplained catalog differences**. The populated upgrade preserved all 31 seeded rows across the 24 tables inspected, including an unfinished Creative draft and a held Research reservation. This report covers local PostgreSQL fixtures at the pinned commit. An independent Vibe review and a second local replay are recorded below. Maintainer acceptance remains open.

## Fresh database

From the repository root, `./tools/ci/pr.sh --only parity` passed in 47 seconds, including 89 tests in 13 files with no skips. The parity job used `pgvector/pgvector:0.8.7-pg18-bookworm` at digest `sha256:38681dc6eaf55308e2a4c6de392d131652dcfac70e1263e35cd9b5ea3fe39782`. The runner reported `PASS 1 actual 52-entry migrator fresh and rerun`.

| Comparison | Observed result |
| --- | --- |
| Scratch Drizzle model and migrated PostgreSQL catalog | 289 relations in the registered baseline, 44 `creative_` tables in the head snapshot. The comparison passed the equal relation count assertion. |
| Raw catalog differences | 549 physical column positions. Zero differences for relations, normalized constraints, indexes, enums, sequences or policies. The comparator strips deferrability clauses. Column names, types, defaults and collations passed the semantic checks. |
| Materialization and controls | Zero failed statements and zero semantic differences. Both the altered CHECK bound and the added partial-index predicate were detected. |
| SQL-only behavior | The [registered baseline](../../../apps/web/drizzle-native-baseline.json) inventories 106 deferred constraints, 317 routines and 358 triggers. These counts describe the baseline. The comparison excludes deferrability settings and does not test the effects of those routines or triggers. |

The [catalog test](../../../apps/web/src/lib/db/schema-parity.postgres.integration.test.ts) distinguishes physical column positions from semantic changes. Code that relies on positional reads still needs explicit column lists.

## Populated predecessor

The [native Creative upgrade test](../../../apps/web/src/modules/creative/infrastructure/custom-attachment-upgrade.postgres.integration.test.ts) uses `openResearchFixture(url, 36)`. Its checked-in assertions stop at 37 entries. That case passed in the native core run.

For the full-prefix check I used a disposable copy of the same fixture on PostgreSQL 16 with pgvector 0.8.2. The additional readback run passed one test in 7.31 seconds. To repeat it, use an isolated native test database under the core runner and make these substitutions in a scratch copy only.

1. Keep the existing owner, Pilot reservation, Research job and Custom image variant setup. Keep the snapshot of the 24 named tables, ordered by `to_jsonb(t)::text COLLATE "C"`.
2. Change both calls to `fixture.upgrade(52)` and the appended ledger length to 52. Keep the original 36-row prefix assertion and the second-pass equality check. The fixture qualifies the SQL with its own schema name, so verify canonical SQL hashes against the source inventory separately.
3. After each upgrade, reopen the owner transaction using the same workspace guard and Creative transaction adapter. Compare `service.getCreative(tx, principal, saved.creative.id)` with the saved Creative DTO. Compare the sole result of `service.listVariants(tx, principal, saved.creative.id)` with the saved variant DTO. Match all saved fields as a subset of each read result, since reads also return derived fields. Compare the original ordered JSON strings with the new snapshot for every table.
4. Query `pg_proc` in the fixture namespace for both functions in [0065](../../../apps/web/drizzle/0065_creative_deletion_join_planning.sql). Verify `proconfig` includes `join_collapse_limit=1` on each pass.

| Seed group | Rows before and after each pass |
| --- | --- |
| Identity | 1 user, 1 workspace, 1 membership and 7 audit events |
| Billing | 1 grant, 10 usage rows, 1 reservation and 1 reservation line |
| Creative | 1 creative, 1 variant, 1 annotation head and 1 annotation revision |
| Intelligence | 1 job, 1 pilot operation, 1 child and 1 request binding |

All 24 original table snapshots matched exactly on both passes, including the eight empty tables. The three attachment guards were present and the new attachment table stayed empty. The draft retained null submitted input and result manifest. Both readbacks preserved the saved format, mode, origin, workspace, title, version and timestamps, as well as variant input, hash, parent and script references and lifecycle. The fixture did not seed completed media or a production tenant.

Both `billing_pilot_creative_assert_bound(uuid,uuid)` and `creative_generated_output_deletion_is_bound(uuid,uuid)` returned the expected local setting after each upgrade. Migration 0065 changes only the two function settings. The deletion repository still maps the source version, media ID, request hash and requester to `source_media_version`, `media_id`, `request_hash` and `requested_by`. The setting check establishes configuration, with no claim about production latency.

## Source fingerprints

All 52 registered tags, timestamps and SQL digests matched `canonicalSql` in the baseline. The 52 snapshots from `0000` to `0051` had 52 distinct IDs, a zero UUID predecessor at the root and no broken predecessor links. The last snapshot index is 51 even though the final SQL tag starts with 0065. No migration or snapshot was regenerated.

| Input under `apps/web` | SHA-256 |
| --- | --- |
| `drizzle/meta/_journal.json` | `722602089ed54dadf056447eb57c3b4fa9a321c66ba4ba4efd5f7e6f7ad19f3b` |
| Journal-order UTF-8 lines of `tag<space>when<space>sha256<LF>` | `24816a01367d0cddd5f1e198eb84800ae7881f02997f8ec9ba3f77020fb4c0fe` |
| `drizzle/0065_creative_deletion_join_planning.sql` | `342c09134d6e7207de51cf2435a1deed9a9b32698ae2741e574c24dd04b71202` |
| `drizzle/meta/0051_snapshot.json` | `1190d4afbabb58020fb0231fb9f8285bd409230e52c4569d6d22c9edfb4ff1c0` |
| Both 0050 and 0051 after removing top-level `id` and `prevId` and serializing compact sorted UTF-8 JSON | `749626e75929d2eeef98028715fb531ff2a942c26cff242c4e81c764fbf89f89` |

The base commit and local results above apply to each comparison. The independent review covered the pinned source, with no claim about later application revisions.

## Independent recheck

A separate Mistral Vibe session using DeepSeek V4.1 Flash reviewed [the original report](https://github.com/f1shyfang/pitstop/blob/48683394b5eff9fe4515f47f55e8322edefa3e13/docs/verification/issue-1/parity.md) against the fixture, catalog comparator and baseline. It identified an incorrect empty-table count and highlighted the scope of constraint normalization and DTO comparisons. The results above incorporate those corrections. This was a source review by an automated agent.

Codex repeated the checks on that same documentation-only revision of the pinned source.

- `./tools/ci/pr.sh --only parity` passed in 45 seconds, with 89 tests in 13 files. The emitted category counts showed 549 column differences and zero in every other compared category. All five fingerprint rows matched when recomputed.
- The disposable populated fixture ran once and passed. Both passes returned the same 31 seeded rows across 16 populated and eight empty tables. All 24 ordered row snapshots matched on each pass, as did the saved DTO fields and both function settings. The second pass reapplied no migrations.
- The core runner selects `pgvector/pgvector:pg16` in [local-db.sh](../../../tools/ci/local-db.sh). This populated replay uses a different server from the fresh PostgreSQL 18 parity check. The result covers the Custom image fixture only.
