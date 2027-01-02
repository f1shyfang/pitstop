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

## Reconciliation with main at 0b527069

Codex independently reviewed the corrected report at `83d5a94d` and repeated the checks against [integrated main](https://github.com/f1shyfang/pitstop/tree/0b5270693e56c33b24959a58c17481915bc554af) merged into #451 at `48b5c2d3d4486d3935d605f4ab579b3fea810b30`. The only difference from main was this report. This is automated review. A maintainer still needs to accept the evidence for #361.

Between `47edc369` and `0b527069`, 66 files changed, including Creative generation jobs, the generation repository and renderers. The migration tree, registered baseline, database comparison code, populated fixture, Creative draft service and deletion mapping did not change. The CI runner change forwards proxy settings to the worker build. None of these changes invalidates the scoped parity result. The draft fixture does not exercise the new renderer paths.

- The 52 journal entries matched the baseline in order by tag, timestamp and SQL digest. All five fingerprint rows above reproduced. All 52 snapshot IDs were distinct and linked from the zero root. The final snapshot contains 289 tables, including 44 Creative tables.
- The isolated PostgreSQL 18 parity job used the same image digest as above. It passed the fresh 52-entry migration and rerun, catalog checks and both negative controls. It reported 549 physical column positions, zero semantic differences and zero failed statements. The normalized comparison still excludes deferrability and does not establish behavioral equivalence for all 106 deferred constraints, 317 routines or 358 triggers.
- The disposable 36-to-52 replay used PostgreSQL 16.16 with pgvector 1.0.0. One extended test passed. On each pass the 24 ordered snapshots matched exactly. The group totals were 10 Identity, 13 Billing, four Creative and four Intelligence rows. The 16 populated tables held 31 rows. The eight empty tables were the three Billing allocation, generation and storage-effect tables and Creative scripts, media, jobs, quotes and outbox. The new empty attachment table is separate from those 24.
- The 36-entry ledger prefix survived, the second pass left the 52-entry ledger unchanged, and all three attachment guards were present. Both owner readbacks matched the saved Creative and sole variant fields. Both UUID-pair functions returned `join_collapse_limit=1` after each upgrade. These assertions cover the Custom image draft and held Research fixture only.

### Local CI on the integrated revision

Node 24.22.1 and pnpm 12.14.0 ran the repository wrapper. Times include setup. Counts below include repeated invocations, with no credit for skips or TODOs.

| Command | Result |
| --- | --- |
| `--only parity` | PASS 33s, 89 tests in 13 files, no skips |
| `--fast` | PASS 62s |
| standard | FAIL 753s. Install, trust, policy, lint, types, workspace and build passed. Web shards failed with 4, 1 and 1 Creative renderer failures respectively. Web totals were 6,523 passed, 1,156 skipped and one TODO. Workspace totals were 117 passed and six skipped. |
| `--native` | PASS 1353s. Core 707s, Creative deletion 141s, Research 819s, linked draft 467s, parity 49s, Social 467s, Biome 6s and web types 54s. Vitest reported 2,124 passed and eight skipped across invocations. |
| `--only web-1` | FAIL 356s, 2,028 passed, four failed, 347 skipped (dialogue and reply) |
| `--only web-2` | FAIL 341s, 2,243 passed, four failed, 413 skipped (motion, slides and takes) |
| `--only web-3` | FAIL 460s, 2,249 passed, one failed, 396 skipped, one TODO (materials) |

The native skips were conditional Brand migration, Social, PDF and public website checks and three native-only cases under the embedded media backend. The migration and Social cases also run in dedicated configurations. Standard skips include opt-in database and external checks. No live acceptance is inferred.

All failed cases reported local media processing errors in unchanged Creative renderer code from main. Disposable diagnostics with FFmpeg 7.1.5 showed non-monotonic AAC timestamps and failures creating threads under the compositor's process limit. The exact failing samples varied. The standard gate remains blocked pending a separate renderer resolution and successful rerun. After that, a maintainer must review the normalized catalog scope, SQL-only limits and populated readback and decide whether to accept #361. This report does not approve the PR.

## Recheck after #496 on main at 15e891c2

Codex independently repeated the database checks on [e10b67905c61b2a187f08d3bc91588540f9482f4](https://github.com/f1shyfang/pitstop/commit/e10b67905c61b2a187f08d3bc91588540f9482f4), integrating [main 15e891c239538d241191e8dbadada2243ed7f8e1](https://github.com/f1shyfang/pitstop/commit/15e891c239538d241191e8dbadada2243ed7f8e1) into #451 at `c2e76d9e0fbe71bf43be97a35adc14feca268a1b`. Only this report differs from main. The renderer changes in #496 are present. The earlier web failures describe the previous base. See [#451](https://github.com/f1shyfang/pitstop/pull/451) for the candidate SHA, gate output, skips and review status.

- All five fingerprints above reproduced. The journal still ends at 0065. All 52 SQL digests, tags and timestamps match the registered prefix. The 52 distinct snapshot IDs form one chain from the zero UUID. Snapshot 0051 contains 289 tables, including 44 Creative tables.
- Fresh PostgreSQL 18.7 with the pinned image above passed `--only parity` in 217s including setup (89 tests in 13 files, no skips). The fresh 52-entry migration and rerun passed. The comparator reported 549 physical column positions, zero other differences and zero failed statements. Both negative controls passed.
- A disposable PostgreSQL 16.16 and pgvector 1.0.0 replay passed one test in 36.45s. An initial scratch setup stopped before seeding at the extension guard. The successful run enabled both required extensions on a fresh test database. Both upgrades from the 36-entry fixture preserved the 31 rows listed above, all 24 ordered snapshots, the saved Creative and variant fields and the original ledger prefix. The second pass left all 52 ledger entries unchanged. The three attachment guards were present and the additional attachment table stayed empty. Both UUID-pair functions had `join_collapse_limit=1` on each pass.
- The normalized catalog check excludes deferrability. The two setting checks and attachment guard inventory leave full SQL-only behavior unverified across the 106 deferred constraints, 317 routines and 358 triggers. The DTO readback covers one unfinished Custom image draft. No completed media, live provider or production acceptance was tested. Independent review of the final head remains separate from this automated replay.
