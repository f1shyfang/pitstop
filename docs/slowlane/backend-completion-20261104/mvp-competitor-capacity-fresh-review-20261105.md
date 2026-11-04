# Fresh independent competitor capacity review, 5 November 2026

Verdict: **NEEDS WORK — finite acceptance is incomplete.** Reviewed source commit `b00dbe02` against `6825373b`, the approved revised plan and its independent review. During review HEAD advanced to `e593e7ec`; the Billing/Intelligence/composition/0020 diff from b00dbe02 remained empty. Root's uncommitted continuation work and later staged integration work were preserved. This report owns no source edits, installation, migration execution, provider action or cleanup.

## Confirmed findings

### P2 — Expected pilot unavailability becomes HTTP500 at the new caller boundary

`apps/web/src/modules/intelligence/infrastructure/runtime.ts:124` returns the Billing wrapper directly, and its preparation call at :130 lets `PilotPersistenceError` propagate unchanged. New preparation in `billing/infrastructure/pilot-repository.ts:383-385` throws `PILOT_BASELINE_UNAVAILABLE` for persisted unavailable competitor totals; :409-412 throws `PILOT_UNCONFIGURED` for absent/inactive grant, and :599-603 throws baseline unavailable for an unmapped legacy committed receipt. `intelligence/presentation/http.ts:44-45` recognizes neither type nor code and returns `INTERNAL_ERROR`/500. Both real create and archive handlers use this runtime and their enclosing `authenticated` helper passes the exception to that formatter.

This breaks the expressly retained unavailable503 behavior for existing storage-only-enrolled workspaces and the approved reconciliation state for expired legacy committed receipts. It does not leak capacity; the transaction rolls back. The failure is truthful state classification and missing runtime-to-HTTP translation, rather than an actual unexpected server defect. Fix only the expected pilot availability errors at the Intelligence boundary, preserving SQL/constraint/commit failures as failures and preserving tombstone decisions only after successful transaction completion.

Validation: executed the real imported `toFailure(new PilotPersistenceError(code,...),...)` under Node24 + tsx + react-server conditions for `PILOT_UNCONFIGURED` and `PILOT_BASELINE_UNAVAILABLE`; both printed500 and `INTERNAL_ERROR`. Searched both changed runtime/handlers and found no translation. An attempted standalone actual-runtime script encountered Next's React server/client import mismatch before executing its body; it made no fixture mutation and is not native route evidence. Add real native route absent-grant, unavailable-grant and raw expired committed-receipt cases to lock the correction.

### P1 acceptance gap — Permanent request denial, failure atomicity and opening-capacity lifecycle are not demonstrated

`billing/infrastructure/pilot-first-owner-capacity.postgres.integration.test.ts:126` contains one broad native test. It substantively covers fresh empty default enrollment, outsider denial, create, one PATCH, duplicate-website rollback, owner transfer/former-owner denial, successor archive/replay, ten admissions, two attempted final-slot requests and refill. Those are useful and passed. The added `intelligence/presentation/pilot-owner-binding.test.ts` contains three orchestration tests with injected prepared/proof success objects; it does not exercise the issuer's negative branches or real transaction finalization. The captured-handle unit case at `pilot-runtime.test.ts:94` expires a ports object with null tx and does not issue or misuse a real prepared/proof pair.

No new suite executes raw expired committed or raw scrubbed receipts; permanent tombstone repeat/different-digest behavior; blocked audit/insert failure; callback-success followed by deferred COMMIT rejection; resource/audit/receipt/proof/effect/map/generation/projection failure rollback; actual nonempty opening inventory with active/archived entries and proven opening archive; 200/201/multipage collector boundaries and unsupported provenance; same-key concurrency or archive-versus-create; copied/cross-tx/mismatched/consumed prepared/proof pairs; wrong actual audit identity/action/metadata/receipt evidence. Core required replay checks such as create replay after archive and changed-intent permanent conflict are also absent from the native test. Existing general opening/idempotency arithmetic or registry tests do not call this new production collector/issuer and cannot establish these branches. These are explicit finite gates in the approved plan, not expansion into deferred G01/G03/provider/commercial work.

The most important next evidence is (1) native scrubbed tombstone commits once before409, and a post-callback deferred failure cannot become committed denial; (2) full domain/receipt/audit/reservation/allocation/effect/usage rollback after late failure; (3) actual independent nonempty opening-capacity release; (4) issuer proof misuse and exact audit/receipt rejection. Retain the reviewed exact candidate migration and all permanent provenance while testing. Passing the present broad journey cannot substitute for those gates.

The final-slot race at native :332-348 uses Promise.all over real route calls, but has no barrier or backend PID evidence. Identity's workspace fence serializes actual SQL, as intended; without proving both distinct transactions reached the contested boundary before release, the result [201,503] is also obtainable from sequential requests. Add deterministic interleaving/connection evidence as the plan requires rather than representing this case as the full concurrency gate.

## Source and SQL assessment

No additional confirmed conservation, current-owner or opaque-token defect was found in the reviewed source. The fixed wrapper uses private WeakMaps, same-AppTx identity, live scope checks and finally invalidation; prepared/proof pairing and consumption enforce the intended narrow capability shape. Real caller order is preparation before domain state, actual returned audit, committed exact receipt, independently reloaded evidence/proof, then settlement. Identity's locked current-owner authority is revalidated before grant/meter locks; locks remain held throughout the enclosing transaction. Permanent preflight ignores ordinary receipt expiry, and scrubbed decisions return normally before HTTP conflict. Permanent replay uses immutable create/archive effects and reloads retained current domain state. Creator lineage is independent of successor current-owner authority.

Migration `0020_pilot_competitor_archive_lineage.sql` SHA256 is `026ed852620a7a8796c3ff8087a0fa3cc5698a7571b3e36fb333ce66f1484991`. Its function retains the existing owner lock, allocation/generation, resource/receipt and SQL proof-hash checks, and adds bounded create-predecessor + permanent mapping + original creator audit checks for the Intelligence edit/archive path. Legitimate current CAS may exceed immutable create v1; prior original creator need not equal current owner. The ordinary same-version branch remains for other operations. No table shape or unrelated producer change is required. Root retains journal/snapshot/migration-registration acceptance and independent exact installed-function pinning.

The collector has scoped UUID keyset reads, fixed201 lookahead/200 page output, immutable resource observations and delegates permit/completion/backing to the central runner. Empty enrolled inventory is proven natively. Nonempty opening and negative backing behavior remain acceptance gaps, so this is not an opening-capacity runtime acceptance claim.

## Executed checks

From `apps/web`, Node `/opt/homebrew/opt/node@24/bin` (24.22.2) and actual pnpm:

```sh
PATH=/opt/homebrew/opt/node@24/bin:$PATH \
PILOT_INTELLIGENCE_OWNER_TEST_DATABASE_URL=postgres://backend_test@127.0.0.1:55484/test_mvp_capacity_20261105 \
pnpm exec vitest run \
  src/modules/billing/infrastructure/pilot-first-owner-capacity.postgres.integration.test.ts \
  src/modules/intelligence/presentation/pilot-owner-binding.test.ts \
  src/modules/billing/infrastructure/pilot-runtime.test.ts
```

Result: **3 files,11 tests passed,0 skipped**,1.91s. Native suite uses PostgreSQL fixture `test_mvp_capacity_20261105`, role `backend_test`, the authorized127.0.0.1:55484 target and preinstalled candidate function. It retains newly enrolled permanent test lineage and does not install schema or clean it up. No provider calls. No full coverage instrumentation was run. Root retains broader regression/typecheck/CI and final merge gates.

MVP deferrals remain intact. Existing unavailable-grant recovery is required future finite work; this review does not demand it in the present fresh-enrollment increment or claim it completed.
