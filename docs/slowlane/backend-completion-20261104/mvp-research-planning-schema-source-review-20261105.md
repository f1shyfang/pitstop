# Research Planning schema independent source review

Verdict: NEEDS FIXES before native execution or integration. Four substantive findings below. Source-only review of frozen SQL `050b775171b776ce4434aa24509b7853a800d183c22c387a3575a0d7170ccc16` and its six companion files against root freeze, revised proposal, actual canonical prior SQL and the frozen producer. No database/native/browser/provider/source/index effects or tests executed. Source repro paths below are not claimed native reproductions.

## Findings

### P1 — Migration drops a model-only constraint name

`apps/web/drizzle/0024_research_planning_use.sql:83` drops `intelligence_outbox_event_ck`. Actual canonical `0006_recovery_domains.sql:263` creates the event-type check anonymously inline, rather than using this model/snapshot name. PostgreSQL names this column check `intelligence_invalidation_outbox_event_type_check`. No prior migration creates or renames it to the name dropped by0024 (searched every previous SQL file).

The actual canonical18→19 upgrade therefore fails before adding the new protocol. Even ignoring a missing drop while leaving the original check would reject new invalidated events. Drop the actual canonical old constraint, then install the intended new closed check. If deliberately supporting a separate model-pushed database path, handle the two known names explicitly without swallowing unrelated schema errors. Native upgrade must exercise actual canonical SQL, not a model-created facsimile.

### P1 — Fresh source usability allows erased citations

`planning_research_assert_current_use` at lines260–264 and `intelligence_opportunity_assert_current` at lines363–365 test only head redaction/current revision and nonNULL source class. They never require a retained nonblank revision excerpt or validate the exact head/revision provenance combination. The producer resolver correctly performs these checks, but the SQL birth invariant is weaker.

Source repro: create a valid fresh active opportunity (or use+lineage/binding), flush constraints, then `UPDATE intelligence_evidence_revisions SET excerpt=NULL` for its current citation without changing the evidence redacted flag. Canonical0023 explicitly permits revision content clearing while preserving immutable provenance. The mutation correctly schedules the new deferred recheck, but the predicate still passes. Direct fresh birth against an already erased revision likewise passes. Whitespace-only content has the same problem.

Require current readable nonblank content in both SQL predicates, using the exact ECMA whitespace set already grounded in0023's delivery-birth guard at line862, plus the closed actual provenance matrix (manual origin with NULL provider/version and appropriate manual class/kind; actual Tavily/discovered_source or Meta/competitor_ad with appropriate kinds and matching head/revision origin/provider/version). This does not make provider text verified. Retain marker-limited same-transaction rechecks so historical erasure remains legal. Test null, empty, Unicode-whitespace, wrong origin/provider/version and later historical erasure separately.

### P1 — TRUNCATE bypasses the rescheduled fresh checks

The new mutation coverage at lines424–425 is exclusively row-level INSERT/UPDATE/DELETE. `intelligence_insight_sources` has no prior or new TRUNCATE guard, and no table references its rows with an FK. The six protected TRUNCATE tables at lines421–422 exclude this mutable citation graph. Prior0023 protects research accounting/proof/Billing tables, not this graph.

Source repro: create valid fresh opportunity/use/binding with cited graph; `SET CONSTRAINTS ALL IMMEDIATE` to flush the current checks; `TRUNCATE intelligence_insight_sources`; commit. TRUNCATE does not fire row triggers, so the now-empty graph schedules no second fresh check. The new current proof can commit without citations. Add explicit statement-level coverage/rejection for this mutation path, at minimum this source-graph table; keep legal row-level erasure and historical privacy available. A native test must prove the actual TRUNCATE is rejected or the affected fresh proof is revalidated after the early flush.

### P1 — UPDATE moving a citation across workspaces rechecks only its destination

`planning_research_recheck_transaction` at line399 derives OLD.workspace_id only for DELETE and NEW.workspace_id for every UPDATE. This omits the source workspace when a mutable citation row is rebound. Existing intelligence_insight_sources FKs are same-workspace parent identity checks, not an immutability guard; its workspace/insight/evidence tuple can be updated to another valid existing workspace's parents.

Source repro: have valid parents in workspace2; create fresh opportunity/use in workspace1; flush all constraints; UPDATE its insight-source row to the valid workspace2/insight2/evidence2 tuple. The queued UPDATE checks workspace2 only. Workspace1 has lost its required citation but no new workspace1 fresh check is scheduled. Recheck both distinct OLD and NEW workspace scopes on relevant UPDATE, with deterministic multi-workspace lock order, or prohibit the relevant identity rebind explicitly. Do not confuse this with a DELETE, whose OLD scope is already handled. Native coverage should retain the exact original workspace's proof and demonstrate refusal after early flush.

## Other source conclusions

The five tables, composite tenant identity FKs, current/active uniqueness, immutable source/use/review/receipt history, no historical reactivation and explicit no-link marker are consistent with the approved contract. Campaign epoch advances exactly one with campaign.version; detach can leave a gap and stale/revoke does not restore selection. Server-owned txid markers are immutable or server-stamped as appropriate; no xmin/timestamp inference. Producer SQL omits validation_transaction_id as required. Uses and bindings are rechecked only in their birth transaction, and opportunities in their current validation transaction, preserving historical erasure behavior.

Receipt SQL matches the actual persisted event protocol/type/locators/generation and checks all matching retained uses, including retired rows, against post-application state/counts. Ambiguous legacy rows have the approved checked-zero-only path when all retained workspace uses are absent. New INSERT cannot select legacy; existing unchanged historical acknowledgments and nonUUID receipt strings are preserved. ACK compares immutable receipt UUID::text without casting old strings, and the reverse deferred guard requires new receipt+ACK together. These are integrity checks, not runtime capability/current-owner/audit proof; those integration gates remain separate.

Publishing/replay lock-prefix changes, current review/approval validation, owner-independent coordinator, genuine downstream readiness and atomic audit remain the other implementation owner's responsibilities. This schema does not supply runtime authorization. Table triggers lock Identity/Intelligence after the triggering row operation when called through raw SQL, so actual supported caller prefix and concurrency behavior still require native integration proof; no source-only deadlock freedom is claimed.

## Metadata and hashes

Actual0018 SHA matches the report and contains all four marker families, including opportunity.validation_transaction_id and campaign.research_epoch_transaction_id. Journal length19 ends at index18/tag0024_research_planning_use; snapshot parent matches0017; exactly five tables added and none removed. Thus the reported concern about a pre-marker snapshot is not present in these frozen bytes. Native compilation and populated upgrade have not run. Snapshot parity cannot validate custom trigger SQL or actual old constraint names.

- `apps/web/src/modules/intelligence/infrastructure/audience-opportunity-schema.ts`: `3e07aea3b403d0eb2605a10088eec7eb72b1c26514af687e1f064b18bb99a436`
- `apps/web/src/modules/intelligence/infrastructure/schema.ts`: `e35f2cb2425b9e196c0667a7ecc29d3abc8389c9f01cf4cf2d78e6a2455a068b`
- `apps/web/src/modules/planning/infrastructure/research-use-schema.ts`: `859020bdfc0d3fc3a13d21ff9926591682fb94d8fb7a1048401f177505ac1cdb`
- `apps/web/src/modules/planning/infrastructure/schema.ts`: `eea2bcc6251d8dbfff830ed1aa66f4ce055b2c18174e92512900b954779aa25d`
- `apps/web/drizzle/0024_research_planning_use.sql`: `050b775171b776ce4434aa24509b7853a800d183c22c387a3575a0d7170ccc16`
- `apps/web/drizzle/meta/_journal.json`: `81d107f42758ee96b7ef1bd8af6665f988365f6d4550139db2809cc6694d9e9a`
- `apps/web/drizzle/meta/0018_snapshot.json`: `c55d40fec2db9442e24fc7fd1191d0b3f1e7ef82962c50cff24c0360691631ca`
