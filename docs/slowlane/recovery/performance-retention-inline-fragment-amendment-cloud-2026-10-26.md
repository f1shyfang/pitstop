# Performance retention inline SQL fragment amendment

Date: 2026-10-26. Independent GPT-6.1 Sol medium review and bounded continuation proposal. **PROPOSED: separate independent plan review and explicit root GO are required before source changes.** This document grants no implementation, test execution, database connection, target reuse/reset, provider or production authority. No commit accompanies this document.

This supplements, and does not replace or edit, `performance-retention-lease-clock-plan-cloud-2026-10-26.md`, SHA-256 `4f5e6eb0fcdf8eb094c41ae2e485f23d276cd72cc345b0dca8ee11cef1d5c81a`. Inspected application/fixture source is `ced4efe40a4d27051946a32b27eb85548854ef02` in `/workspace/slowlane-performance-retention-clock-cloud-20261026`, on accepted base `ac1558cb6b719d10456dd40682667d4172ccbe1e`. Recheck exact source and ownership before implementation.

## Observed defect and evidence limits

Root's first native attempt on dedicated database OID `372106` failed: 15 pure controls passed, nine native cases failed, and Vitest reported one unhandled rejection. The preserved log is `/workspace/slowlane-performance-retention-root-native-20261026.log`; total reported duration was 7.78 seconds. The first native case never reached its request-key DELETE barrier. Later cases were denied by the fixture's HOLD latch. These are failed native observations, not nine independently exercised retention failures or a 60-second expiry proof.

Read-only inspection confirms a pre-existing production defect inside `runRetentionSweep`. Its stale-epoch branch at inspected line 1674 and old-conversion branch at line 1710 each assign `const pairs = sql` with a standalone `UNNEST(...)` tagged template. The actual `database.ts:queryFor` tag immediately calls `tx.execute(...).then(normalizeRows)` and returns a Promise; it is not a fragment constructor. Consequently the first assignment dispatches invalid standalone SQL beginning `UNNEST`, producing PostgreSQL SQLSTATE `42601`. The unawaited assignment also explains the reported unhandled rejection. Interpolating that Promise into subsequent DELETE queries cannot supply the intended SQL relation.

The fixture's failure and teardown report target-schema preservation/HOLD. The log does not contain a complete independent PID/socket closure receipt. This review makes no database inspection and does not infer complete rollback, absence of live sessions, or cleanup merely from process completion. Root must retain the failed target/log and independently resolve any session/state uncertainty before granting another attempt.

## Exact source ownership

Keep the original two-path allowlist:

1. `apps/web/src/modules/performance/infrastructure/repository.ts`: ONLY the two `pairs` declarations and their eight consumers inside `runRetentionSweep`, in addition to the already reviewed exact-row lock and five clock expressions from the parent package.
2. `apps/web/src/modules/performance/infrastructure/retention-lease-clock.postgres.integration.test.ts`: existing actual-repository branch controls and necessary narrowly justified regression assertions/pin maintenance only. Existing canonical-valid all-family fixtures already exercise both affected branches; do not remove or replace them with a mocked repository or adapter.

No `database.ts`, shared SQL/query interface, adapter, worker, Identity, schema/migration, provider, financial, other repository method or existing fixture changes. No generic fragment helper, new dependency, raw SQL concatenation, type assertion that turns a Promise into SQL, or global change to tagged-template semantics. Necessary changes beyond these regions require a new amendment and ownership decision.

## Minimal method-local correction

Remove both eager `const pairs = sql` assignments. Retain their selected-row arrays and existing `sql.array(...)` values/expressions. Inline literal `UNNEST` SQL directly inside each existing awaited DELETE tag:

```ts
AND (c.namespace_id,c.token_hash) IN (
  SELECT * FROM UNNEST(${sql.array(namespaces)}::uuid[],${sql.array(hashes)}::char(64)[])
)
```

Apply the same expression to the stale-epoch DELETE from `performance_token_history_epochs`, using its existing `e.namespace_id,e.token_hash` tuple. Keep coverage deletion before epoch deletion.

For old conversions, inline the following relation into all six existing DELETE statements:

```ts
SELECT * FROM UNNEST(${sql.array(sourceIds)}::uuid[],${sql.array(eventIds)}::varchar[])
```

Preserve their exact order and tuple columns:

1. `performance_attribution_heads`: `(h.source_id,h.source_event_id)`.
2. `performance_attribution_results`: `(r.source_id,r.source_event_id)`.
3. `performance_attribution_jobs`: `(j.source_id,j.source_event_id)`.
4. `performance_conversion_adjustments`: `(a.source_id,a.conversion_source_event_id)`.
5. `performance_conversion_heads`: `(h.source_id,h.source_event_id)`.
6. `performance_conversion_revisions`: `(r.source_id,r.source_event_id)`.

This is multi-argument UNNEST, pairing the two arrays by position, not independent membership predicates or a Cartesian product. Both arrays remain derived from the same selected rows in the same order. Preserve the existing nonempty branch guards, UUID/char(64)/varchar array casts, workspace predicates, selected inputs, locks, limits, cutoffs, deletion actions and return counts. Do not widen any matching key or replace these bounded selections with an unbounded scan.

`queryFor` explicitly recognizes the SQL object returned by `sql.array(...)` and embeds it in the enclosing query. Thus each corrected DELETE is one valid awaited statement containing `SELECT * FROM UNNEST(...)`; no standalone tagged query is needed. This is the smallest bounded correction. Changing the shared adapter would alter unrelated callers and is outside this amendment.

## Preservation and verification gates

Keep the parent package's exact-row lock and five fresh-clock expressions, fixed 60-second lease, policy timestamps, `current_date`, strict/inclusive comparisons, retention/dependency policies and Workspace/AppTx ownership unchanged. Retain the reviewed deferred-query guards, private cleanup authority, source/target/tool pins, socket restrictions, owned-PID cancellation, HOLD latch, concurrent bounded closes and all timeout limits. No fixture lease edit, SQL rewrite, shortened lease or affirmative proof callback is permitted.

Before source PASS, review the full method delta: exactly two eager fragment assignments removed, eight enclosing DELETE queries corrected, and no accidental changes to clauses/order or other methods. Reinspect actual `queryFor` and `sql.array` behavior rather than assuming the tag constructs SQL. Source review must also confirm no remaining `${pairs}` interpolation or standalone tagged UNNEST within this method.

Root schedules pure controls, proper Next type generation/typecheck and unchanged regressions after independent source review. Existing native all-family live/expiry/cancellation cases must reach both stale-epoch cleanup and old-conversion cleanup using actual repository SQL. They must retain whole-row rollback snapshots, old referenced metric/coverage protection and cross-workspace sentinels. A native PASS requires zero unhandled rejections; suppressing the standalone error or weakening the fixture is not acceptance.

For the genuine expiry control, retain database observations proving the grant is live at the actual unchanged request-key DELETE wait and expired after the conservative upper bound. Require the exact final CAS conflict and complete caller-transaction rollback, then independently review receipts/logs. The current failed attempt proves none of those outcomes. Positive, caller-abort, owned-cancellation, Workspace/job-row waits, continuation and not-claimable controls remain required.

## Root-only execution and release

After separate independent plan review/root GO, author only the scoped source change. Independent exact-source review and root verification precede any new native grant. Root must re-pin the resulting exact HEAD and actual repository/fixture/source/dependency/tool hashes; no self-derived expected values substitute for root review.

Database OID `372106` and its preserved schema remain HOLD. Do not automatically reuse, drop or reset them. Root chooses a fresh dedicated target, or separately inspects/re-attests a retained target and explicitly grants its disposition and later use. Preserve the original failure log before any further attempt. All actual native work remains root-owned and exclusive under the parent plan's budgets and cleanup contract.

No provider, purchase, financial, schema or production activation follows. This action writes only this new proposed document; it executes no SQL/tests and edits no source or existing plan.
