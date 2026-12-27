# LinkedIn outbound recovery and live evaluation

Refs [#15](https://github.com/f1shyfang/pitstop/issues/15) and
[#23](https://github.com/f1shyfang/pitstop/issues/23). **Release blocked.**
Private prospect outreach has its own evidence and spend approvals. Keep
both Social generation modes off. This branch has no live entry point.

## Reconciliation against main at a65db8ee

The source is the closed, unmerged [#26 at c465f8d0](https://github.com/f1shyfang/pitstop/tree/c465f8d0a58ff107695d2fa42c187fa979137040/apps/web/src/modules/creative/outbound).
Recover the pure context, validation, acceptance, export and execution
policies with their tests, plus the frozen synthetic inventory and storage
schema. No users or permissions are provisioned. The earlier application's
shared Identity, Billing, Jobs and Studio edits require separate review.
Its provider, worker, endpoints, client and live harness remain on the
pinned commit. Never merge that branch wholesale or replay its old
journal against a deployed database.

- Main already uses `0046_intelligence_invalidation_retry`. Keep all 48
  SQL files, snapshots and journal entries through `0061`. The guarded
  Drizzle generator produced snapshot index 48 from the current union.
  The SQL tag advances independently to `0062_linkedin_outbound`.
- Generated DDL for the 20 outbound tables matches the old outbound SQL
  up to its two SQL-only functions and triggers. Preserve both protections
  for draft identity/context epochs and candidate slots. The full SQL
  retains SHA-256 `b60cc01f9adc47785e12de531c918acb592ab8dc56568e013111f0c31f63ba2d`.
  The old snapshot at index 32 would discard intervening schema history.
- For an environment that ever applied draft #26, stop. Compare the actual
  ledger, catalog and stored data with the reviewed chain. Require an
  environment-specific upgrade plan and a tested restore before proceeding.
  Never rewrite ledger rows to force a match. Roll back application access
  first and preserve the additive tables and receipt history.

## Local verification

Run from the repository root with the pinned tools.

```sh
pnpm --filter web exec tsc --noEmit --incremental false
pnpm --filter web exec vitest run --maxWorkers=1 --no-passWithNoTests \
  src/modules/creative/outbound/ src/lib/db/migrations.test.ts \
  src/lib/db/schema-parity-generation-guard.test.ts
```

Follow the [native parity procedure](slowlane/verification/migration-parity-20261115.md)
using the current journal and `0048_snapshot.json`. Use an owned empty
canonical database and a separate model database. The embedded upgrade
test exercises the two SQL triggers and preservation of pre-existing data.
The native PostgreSQL 17.12 rehearsal with pgcrypto 1.3 passed fresh
migration, rerun and populated upgrade from 48 to 49 entries. The upgrade
kept a seeded chat and created `outbound_candidates`. All 49 historical
prefixes and the final 289-table model passed native catalog comparison,
with zero failed statements and zero semantic differences. The checked-in
native baseline is the PostgreSQL 17 receipt. Guarded generation after
recording it reported no changes.

### PostgreSQL 18 verification

A disposable PostgreSQL 18.7 cluster with vector and public pgcrypto 1.4
passed the fresh migration, repeat migration, whole schema comparison
(289 tables), both negative controls and all 49 historical prefixes.
There were zero failed statements and zero semantic differences. The
checked-in PostgreSQL 17 baseline and SQL are unchanged.

PostgreSQL 18 assigns names to NOT NULL constraints. At 0035 both capacity
tables truncate to the same prefix for `created_transaction_id`. The
diagnostic model now creates requests before receipts, matching 0035. It
preserves raw generator SQL, compares the actual names and still reports
missing or extra constraints. The digest prerequisite accepts pgcrypto 1.4
only on a verified PostgreSQL 18 server. It still compares source and model
membership, declarations and flags and runs the known-answer test.

To repeat, use a fresh loopback PG18 service, separate allocated canonical
and model databases and the repository's native allocation manifest. Install
both extensions in public on each database and migrate the canonical database
twice. Set `SCHEMA_PARITY_CANONICAL_DATABASE_URL`, `SCHEMA_PARITY_MODEL_DATABASE_URL`,
`NATIVE_TEST_DATABASE_ALLOCATION_MANIFEST`, `SCHEMA_PARITY_NATIVE_REQUIRED=true`,
and fresh private `SCHEMA_PARITY_EVIDENCE_DIRECTORY` and
`SCHEMA_PARITY_HISTORY_EVIDENCE_DIRECTORY` paths under /tmp. From apps/web run

```sh
pnpm exec vitest run --no-passWithNoTests src/lib/db/schema-parity.postgres.integration.test.ts
node --import tsx src/lib/db/schema-parity-history-audit.ts
```

Check every entry in `prefix-summary.json` for `representable-prefix-parity`,
the expected table counts and zero differences and failures. A completed
replay alone cannot establish parity. SQL-only behavior still needs its own
application tests.

## Operator checklist for a separate live gate

The [historical verification record](https://github.com/f1shyfang/pitstop/blob/c465f8d0a58ff107695d2fa42c187fa979137040/docs/slowlane/domains/creative/linkedin-outbound-generator-verification.md)
reports that the full reviewer-v10 attempt stopped during context checks on
a quota error. Earlier bounded passes, partial cohorts and diagnostics
cannot establish acceptance.

- [ ] Reconcile and review the remaining #26 application and harness code
  on the new base. Prove tenant isolation, revocation, deletion, concurrent
  admission, stale leases, cancellation, settlement and exact manual export.
  Use synthetic data only. No LinkedIn credentials, scraping or sending.
- [ ] Record release commit, deployment, isolated database, workspace,
  owner, model and prompt identities, schema, settings, output guard,
  checker, two independent reviewers and adjudicator. Keep attestation
  false. Verify disk space, private evidence storage and provider capacity.
  Obtain named written approval for a cumulative currency and call cap
  covering generation, review, diagnostics, retries and grading. Stop at
  uncertainty or insufficient headroom. Never log keys or prospect text.
- [ ] Verify the frozen manifest file SHA-256
  `8f2cda5c60526d1295a2431cb145a96eed534f96b61eed4bf8051cb4fee3bd58`
  and run the inventory tests. Prove all five unresolved conflicts prevent
  dispatch. Apply only their predefined resolutions. Exclude hypotheses.
- [ ] Run 30 English cases in both modes three independent times. Keep all
  180 runs and 540 candidates. Require three connection notes of at most
  200 code points each or one initial message and two ordered follow-ups
  of at most 800 each. Verify all caps, placeholders, actor attribution,
  employment scope, product ownership and supported claims. Confirm
  selection alone cannot export. Require current acceptance per step.
- [ ] Run each of the 40 edited-message fixtures three times with fresh
  identities. Require 120 distinct validation jobs and invocations, all 60
  invalid trials blocked and 60 valid trials passed. Separately exercise
  pending attachment and persisted pass/block replay without extra calls.
  Retain 70 context and 120 validation cache proofs outside trial counts.
- [ ] Have both reviewers grade every candidate independently from 0 to 2
  on grounding, relevance, voice and call to action. Record disagreements
  and adjudications. Require no unsupported or contradicted material claim,
  no score below 1, and at least 243 of 270 top scores **per mode** for
  each of relevance, voice and call to action. Require the full scorer to
  return `accepted=true` and final-head checks to pass.
- [ ] Keep attempt, request, job and receipt IDs, timings, actual costs,
  hashes, failures and decisions under restricted access. Reconcile pending
  holds and unknown attempts before any retry. Never reroll a weak score.
  Preserve failures and require a fresh complete approved cohort after a
  fix or release identity change. Record named product, operations and
  billing signoff and verify rollback before release.
