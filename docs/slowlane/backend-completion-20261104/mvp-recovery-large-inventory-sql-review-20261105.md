# Independent actual SQL optimization delta review

Verdict: **bounded source PASS; no confirmed P1/P2 in this SQL delta.** This does not close native performance, negative-matrix or feature acceptance gates.

Reviewed the current uncommitted canonical `0022_pilot_competitor_recovery.sql` and standalone `pilot-schema.sql` changes against pinned b33554ebdb94f79db075f1b9fc3e88c19758a25f, following the approved large-inventory validation plan. Read-only review: no database, source, index, provider or external writes; only this report written. Concurrent repository/test changes by other workers are not certified by this bounded SQL review.

## Actual delta assessment

- At canonical SQL lines 298–305, the immediate entry function first loads the exact header by ID/workspace/grant. For exact `mvp-current-competitor-v1`, it requires a snapshot matching header/workspace/grant/meter and rejects a missing snapshot, negative ordinal, or ordinal >= immutable entry_count. This runs before all backing-kind branches, so alternative entry kinds cannot avoid the range guard. Snapshot entry_count and entry ordinal are NOT NULL; count is constrained to 0..10000, avoiding a NULL bypass. Zero-entry snapshots reject every entry.
- At lines 453–461, the completeness shortcut requires exact real header protocol, entry table, and INSERT event. It independently loads the exact scoped matching snapshot, fails closed if absent or out of range, and returns early only for an ordinal strictly less than entry_count-1. Header/snapshot events and the final entry event execute the entire unchanged full validator. The global header/snapshot events remain independently scheduled DEFERRABLE INITIALLY DEFERRED INSERT constraint triggers.
- All prior source/fingerprint/classification/provenance/tenant checks remain in the immediate function. All full completeness checks remain after the conditional shortcut, including contiguous ordinals, full backing/entry/source/inventory hashes, source coverage and cardinality, active births, archived no-birth, exact adopted projection and exhausted manifest. No cache, GUC or mark-valid state was introduced.
- A header/snapshot check cannot successfully run while a required entry is missing. After successful validation all [0,entry_count) slots are occupied; PK uniqueness plus the immediate range guard prevents a late entry. Entry/header/snapshot append-only guards prohibit replacement/removal; existing current_inventory same-creation-transaction validation prevents later-transaction append. These properties preserve the approved SET CONSTRAINTS argument: forcing full checks early either rejects incomplete state or establishes a complete immutable ordinal set. Skipping entry-only nonfinal events cannot remove the independently scheduled header/snapshot final checks.
- Legacy headers do not enter either new conditional. The added initial header SELECT does not alter a consumed FOUND result (neither prior changed function uses FOUND); all previous v1 validation statements and full checks remain unchanged. Existing immutable schema/proof/hash semantics are unaffected.

Independently compared the complete two modified function definitions between canonical migration and appended standalone mirror: both match exactly. `git diff --check` on the two SQL files passed. The actual diff contains only the added declaration/scoped immediate guard and scoped deferred-event shortcut in each file; original installer definitions and other functions were not modified by this delta.

## Limits and still-required verification

No native SQL or performance run was executed by this reviewer. Before accepting: run the 3,641 archived inventory through the chunked real command/driver under finite statement budget; execute omitted-final/earlier entry, missing/wrong snapshot, extra and duplicate-in-range ordinal, alternative backing kind, later-transaction append, SET CONSTRAINTS incomplete/complete-plus-late-entry and full COMMIT rollback controls. Preserve existing v1 and source/birth/projection forgery controls. Actual measured performance may still reveal other costs and requires separate evidence; this source PASS does not predict runtime latency.

## Exact reviewed SHA256

- `2929f062723acd51f1aed0da1bf1cd2d515bc3ae858e3866086ee95b6963b009` — `apps/web/drizzle/0022_pilot_competitor_recovery.sql`
- `405cb8c059a16baeb28e4b1789e5fdf1db92b4c69c768d00ccba7e56aaa40486` — `apps/web/src/modules/billing/infrastructure/pilot-schema.sql`
