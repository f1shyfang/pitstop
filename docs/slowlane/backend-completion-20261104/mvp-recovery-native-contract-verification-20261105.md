# Independent native recovery migration and contract verification — 2026-11-05

## Populated canonical 0021 → 0022 native migration

The owned test runs Drizzle's public postgres-js `migrate()` wrapper against the approved native PostgreSQL server. For each run it creates a fresh random owned schema and isolated Drizzle history table, reads the canonical journal/files, and retargets only `public.` qualifiers into that schema while omitting the already-installed `vector`/`pgcrypto` extension statements. It first applies the canonical preceding 16 migrations, including a rerun, then builds real pre-0022 application state at 0021:

- genuine Identity owner/workspace and owner-enrollment intent;
- real storage-only pilot grant, original unavailable competitor opening, permanent slot and initial projections;
- two real legacy source rows (one active, one archived);
- an actual creative-media upload with a live 13-byte storage hold.

Before 0022 it snapshots every existing non-migration base table's row count and sorted JSON digest (excluding only the newly added nullable header field), plus all prior relation OIDs, function OIDs, existing columns, constraints, and noninternal triggers. It then runs actual Drizzle migration 0022 and a full canonical rerun. Assertions prove all saved table data and prior catalog identities/definitions remain, the new recovery column and composite recovery FK exist, and the owned migration ledger has all17 canonical entries. The 13-byte media/hold remains present after migration and is subsequently exercised by the recovery test.

## Native SQL and transaction gates

The successful recovery flow uses actual application owner context, the production default source/collector, and actual recovery command. Two source forgeries are run before acceptance through a custom reader that first delegates to the genuine pinned reader with the actual private permit, then either changes a valid row's SQL fingerprint or omits one inventoried row while claiming exhaustion. Both commands reject; native queries prove no recovery header, entries or Identity intent remain and usage stays on sequence1.

A separate exact-own-schema deferred constraint trigger raises at COMMIT after normal recovery writes have been staged. Rejection rolls back recovery header, entries, all recovery births and Identity intent, leaving competitor usage sequence1. After successful acceptance, ordinary raw SQL attempts to update the receipt operation and an observed entry source ID both reject. The rest of the suite covers actual baseline blocked enrollment replay, real acceptance, create/update/archive, follow-up storage capture, replay/different-key handling, and historical exact replay after revoke.

## Run and retained attempts

Final command, Node24.22.2:

```sh
PATH=/opt/homebrew/opt/node@24/bin:$PATH \
PILOT_COMPETITOR_RECOVERY_TEST_DATABASE_URL=postgres://backend_test@127.0.0.1:55484/test_identitycanonical_20261105 \
pnpm exec vitest run src/modules/billing/infrastructure/pilot-competitor-recovery-contract.postgres.integration.test.ts
```

Final result: **1 file, 2 tests passed, 0 skipped** (1.53s). `pnpm exec tsc --noEmit --pretty false` passed. Biome formatting and `git diff --check` passed; Biome reports two inherited `noNonNullAssertion` warnings copied from the baseline fixture.

Retained failures from iterative harness construction: initial rollback SQL used a nonexistent `opening_meter_sequence` on resource allocations; the next version queried `identity_operations.actor_id` rather than `actor_user_id`. Once populated migration preservation was added, the first run incorrectly compared the intentionally new recovery FK as a preexisting constraint. After fixing that exclusion, native migration passed; that run then exposed the expected extra13 held bytes in the downstream storage assertion, which was corrected to include the preserved pre-upgrade hold. These were harness/assertion issues; no product SQL defect was identified.

## Remaining limits

The forged-source checks independently exercise wrong current fingerprint and omitted inventory under the real permit, but this owned suite does not yet demonstrate wrong actor/intent insertion or raw archived-row birth forgery. Those matrix cases need explicit native proof before they can be claimed. Header/entry immutability update checks are post-acceptance. The COMMIT fault is injected by a deferred fixture-local trigger, not a production fault hook. No production/shared SQL or metadata was changed. The sole owned product-tree artifact is the new untracked test file, left unstaged for root review; the report is this `/tmp` file.

## Added requested forgery cases

Two additional raw/native checks are now included. First, a deliberately wrong but schema-valid permanent Identity recovery operation is inserted for the true current owner and request key (correct purpose/workspace, wrong payload digest). The real recovery command rejects it with the canonical `Operation key was already used.` guard; no opening receipt/entry appears, usage stays at sequence1, and the wrong digest remains unchanged. This verifies intent binding, not actor isolation.

Second, after a valid recovery control, raw SQL creates an otherwise matching allocation row for the archived source and attempts a generation-1 `opening_capacity` birth referencing its actual released recovery entry. The actual native generation guard rejects with `recovery birth must be an active competitor opening allocation`; transaction rollback leaves neither allocation nor generation row. Actor/workspace fence is covered through the real owner command path; this owned suite does not construct a distinct-owner forged header insertion.

Latest verification after these additions: `tsc --noEmit` passed, Biome formatted successfully (three inherited/new `noNonNullAssertion` warnings only), native suite **2 passed / 0 skipped**, and `git diff --check` passed.

# Large-inventory SQL optimization native delta — follow-up 2026-11-05

The same native test now covers the bounded ordinal/completeness cases from the optimization review:

- Before any acceptance, the genuine pinned source reader is wrapped (and validates the actual private permit) then returns omitted first, omitted last, or omitted all rows while truthfully claiming exhaustion. Each is rejected and full transaction cleanup is queried (no recovery header/entries/intent, usage pointer remains1). Wrong fingerprint remains covered too.
- Calling `SET CONSTRAINTS ALL IMMEDIATE` from the permitted reader before the command writes its header forces the incomplete state to fail; full rollback and unchanged usage are asserted.
- After the real accepted control, inserting an entry whose meter has no recovery snapshot (`storage.bytes`) reaches the actual immediate guard and fails `recovery entry ordinal is outside its immutable snapshot`.
- An extra ordinal copied from a valid row but changed to `opening_allocation` backing fails the same immediate bound guard before that alternative backing can be evaluated.
- A duplicate of a real accepted entry attempted in a later transaction fails `current competitor entry does not match its exact observed source`; all source columns are retained, so it demonstrates the creation-transaction fence against later append. The unique ordinal PK is not reached by this later-transaction attempt, so duplicate-in-same-creation-transaction is not claimed.
- After accepted full state, `SET CONSTRAINTS ALL IMMEDIATE` followed by an extra ordinal fails the same bound guard. The accepted control remains intact because these attempts are separate rolled-back raw SQL transactions.

Latest full verification after this delta: **1 file, 2 tests passed, 0 skipped** on the approved native database; `tsc --noEmit --pretty false` passed; diff check passed. Biome formatting passed with three existing `noNonNullAssertion` warnings in the test fixture.

Not covered here: zero-entry recovery control (owned by core's native matrix), raw missing-snapshot mutation (append-only constraints prevent deleting the legitimate snapshot; the rejected entry-with-no-matching-snapshot is tested), a deliberately wrong existing snapshot (tenant composite FK/append-only barriers make fabrication a different case), an in-range duplicate ordinal during the original creation transaction, measured 3,641 archived inventory timing, and every cross-product of SET CONSTRAINTS modes. No SQL/source fix was made by this verifier.

# Final bounded SQL-gate follow-up — 2026-11-05

Closed the remaining root-requested native cases in the tracked owned test file:

- **Same-creation-transaction duplicate ordinal:** a fixture-owned AFTER INSERT trigger on entries inserts `NEW` again for the real `current_inventory` entry. All production BEFORE/AFTER/deferred guards remain enabled. The duplicate reaches the named `billing_pilot_opening_entries_pk` constraint (`23505`) in the original command transaction. The entire attempted acceptance (header, entries, births, Identity intent and usage pointer adoption) rolls back. The fixture trigger/function are removed before the valid acceptance control.
- **Valid evidence on wrong header scope:** after a successful acceptance control, raw SQL copies an actual valid current-inventory entry to the real original opening header. Its initial competitor snapshot exists and composite scope is valid, but the installed current-protocol/source guard rejects the entry as not matching the exact observed source for that header. Query confirms no entry was added to the original header.
- **Completed original transaction, forced checks, then late entry:** using the real recovery command in the same AppTx, the test issues `SET CONSTRAINTS ALL IMMEDIATE` after the complete evidence/birth/projection has been staged, then attempts a late out-of-range entry with alternative `opening_allocation` provenance. The immediate recovery ordinal guard rejects it, and native queries prove the entire original recovery transaction rolled back (header, entries, births, intent absent; usage still sequence1).

These complement the earlier separate deferred-COMMIT fixture-trigger append, incomplete `SET CONSTRAINTS` rollback, missing snapshot entry, extra/out-of-range ordinal, alternative backing kind, omitted first/last/all inventory, later-transaction exact-entry append fence, source fingerprint, wrong intent, and archived-birth tests.

Latest combined verification: **1 file, 2 tests passed, 0 skipped**; `tsc --noEmit --pretty false` passed; Biome formatted successfully with three `noNonNullAssertion` fixture warnings; `git diff --check` passed. This is native verification of this bounded migration/SQL gate set; it does not claim the full large inventory performance run or all cross-product cases.
