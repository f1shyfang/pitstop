# Native Brand old-to-new migration verification

Date: 2026-10-30 UTC. Status: source prepared for isolated native CI; hosted execution is pending.

## Scope and source pins

This adds a native PostgreSQL upgrade scenario for the merged canonical migration history. The implementation is based on current main commit `61e1b9ad2641e701da7b515c8e729b2a1424d14f`. It changes only:

- `apps/web/src/modules/brand/infrastructure/brand-kit-migration.postgres.integration.test.ts`
- `.github/workflows/brand-kit-native.yml`
- this evidence note

The test reads `apps/web/drizzle/meta/_journal.json`, requires its canonical entries 0–6 to be `0000_create_users` through `0006_recovery_domains`, then executes each corresponding checked-in SQL file unchanged in journal order, splitting only on Drizzle's statement-breakpoint comments and wrapping each file in a transaction. This targeted replay does not populate Drizzle's migration ledger or claim to test the Drizzle runner itself; the existing native workflow's separate `db:migrate` step covers that runner on a fresh database. It seeds valid Identity membership, a Brand profile/product, two ordered product-photo links, a general demo, and an older queued plus a newer running refresh job. It applies the exact checked-in `0013_brand_demo_refresh_admission.sql` in one transaction.

## Assertions

The fixture checks that the original product-photo IDs and ordinals and the general demo survive; a product demo can coexist at the same ordinal as a photo while the general demo remains separate; a second product demo is rejected; the oldest active refresh job remains claimable; the newer duplicate becomes `SUPERSEDED`, with incremented revision, changed claim token, and cleared lease; a stale completion cannot revive it; and the partial unique index rejects another active job in the workspace.

The migration transaction pauses after all `0013` statements have run but before commit. Migration statements use a 60-second statement timeout, the competing claim is bounded to 15 seconds, and the activity poll is bounded to 10 seconds. A separate PostgreSQL session attempts to claim the retained queued job. A third session polls `pg_stat_activity` and requires `pg_blocking_pids` to show the claim blocked by the migration backend with a lock wait. After commit, the claim must resume. This checks the transaction-held repair lock directly instead of inferring overlap from concurrently scheduled promises.

## Isolation and workflow gate

The test skips in ordinary runs unless `BRAND_NATIVE_UPGRADE_ACCEPTANCE=true` is explicitly set. When enabled it requires `CI=true`, all four migration/test URLs to match the preflight's synthetic `brand_kit_ci` service contract, loopback host, role and password, and PostgreSQL 16. It verifies the connected database and role plus `CREATEDB` and public-schema `CREATE` privileges before creating `test_brand_upgrade_<random UUID>` from `template0`. It marks ownership only after the CREATE DATABASE command succeeds, then verifies the generated database name, current role, database owner, and PostgreSQL 16 before any cleanup can drop it. It closes its own sessions, waits only for bounded operation cleanup, verifies no sessions remain, and drops only that verified database in the bounded cleanup path after recording any scenario failure. If the create result is ambiguous, identity verification fails, or a session remains, cleanup fails without terminating a session or dropping the database. No user database, external URL, or production fallback is accepted.

The native workflow runs the opted-in file after dependency installation, fresh-database preflight, canonical migration, and vector-extension verification. It triggers on pull requests and manual dispatch as before; its additional push trigger is limited to `MichaelF/brand-kit-native-upgrade-20261030`. A failed native test fails the workflow.

## Evidence status and limits

The source is staged for independent review. Cloud execution was unavailable during authoring, so this note does not claim that the new native scenario has run or passed. The next evidence update should record the exact commit, workflow run, PostgreSQL version, test result, and any failure or skip count.

Older `schema-source-review.md` and `reviewed-integration.sha256` entries describing a reconstructed journal and `0013_snapshot.json` are historical. For merged PR24 head `a09de01981bb0b2ea36c64b39691ea9b3c7eb9d0`, the final registry is entries 0–7 (main `0000`–`0006` plus Brand `0013`) and the generated snapshot is `0007_snapshot.json`, ID `07d98fba-f00f-4e8b-9b48-408315725401`, with `prevId` `e50948d8-a022-440f-a03f-2c1e7e56f6df`. The old `0013_snapshot.json` does not exist in that tree. The coordinator independently verified these SHA-256 values at that head: `_journal.json` `f923862a5091651b1e4eec639a4c404ce40efb99f6198bec432adcd0453e5e68`, `0007_snapshot.json` `cafc37b11fba43002be617de9fa7f569945f8c0fa891b6058050f71ca911de6f`, and `0013_brand_demo_refresh_admission.sql` `5ad9ef814520f3991d43546bf42dc8e4618d1a0a98461e48cfd285ef01618825`. Current main `61e1b9ad2641e701da7b515c8e729b2a1424d14f` resolves to the same GitHub blob IDs for those three files, confirming those exact bytes are unchanged. This note records that source distinction; it does not revise or replace the historical review.
