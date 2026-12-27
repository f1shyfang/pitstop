# E · LinkedIn outbound recovery

Use `MichaelF/content-e` in `../pitstop-tracks/E` after the #231 gate. Base the branch on `a65db8eee687d047122f7c67b77dfcc2c2340e05`. Compare source `c465f8d0a58ff107695d2fa42c187fa979137040`. Requested model hint is 6.3 Astra with high effort.

Read AGENTS.md, docs/issue-tracking.md and docs/development.md. For web code read apps/web/AGENTS.md and the relevant installed Next.js guide. Install pinned dependencies with pnpm install --frozen-lockfile in this isolated tree.

## Assignment

Compare the closed #26 head with the current 0061 journal. Recover isolated outbound domain policies, synthetic cases, schema and SQL-only invariants. Only append 0062_linkedin_outbound.sql with journal index 48 and its new snapshot. Preserve the old 0046 and every applied file. Run the repo generation guard, native prefix and catalog checks, clean install, populated upgrade and rerun on isolated PostgreSQL. Record engine-specific limitations. Inventory deferred service integration. Write a separate outbound evaluation checklist covering quota, reviewer grades, permissions, receipts and rollback. Do not send outreach or import historical live data.

## Write boundary

Only these exact paths may change. E alone owns migrations and the journal. F holds the shared social contract and lockfile. Escalate cross-track changes to the coordinator.

- `apps/web/drizzle-native-baseline.json`
- `apps/web/drizzle.config.ts`
- `apps/web/drizzle/0062_linkedin_outbound.sql`
- `apps/web/drizzle/meta/0048_snapshot.json`
- `apps/web/drizzle/meta/_journal.json`
- `apps/web/src/lib/db/migrations.test.ts`
- `apps/web/src/lib/db/schema.ts`
- `apps/web/src/modules/creative/outbound/domain/execution.test.ts`
- `apps/web/src/modules/creative/outbound/domain/execution.ts`
- `apps/web/src/modules/creative/outbound/domain/model.ts`
- `apps/web/src/modules/creative/outbound/domain/policies.test.ts`
- `apps/web/src/modules/creative/outbound/domain/policies.ts`
- `apps/web/src/modules/creative/outbound/domain/schemas.ts`
- `apps/web/src/modules/creative/outbound/evaluation/fixtures.test.ts`
- `apps/web/src/modules/creative/outbound/evaluation/fixtures.ts`
- `apps/web/src/modules/creative/outbound/evaluation/frozen-manifest.json`
- `apps/web/src/modules/creative/outbound/infrastructure/schema.test.ts`
- `apps/web/src/modules/creative/outbound/infrastructure/schema.ts`
- `docs/linkedin-outbound-recovery.md`

## Verify and deliver

Run from this track's root after committing the changes.

```sh
git diff --check a65db8eee687d047122f7c67b77dfcc2c2340e05 HEAD
pnpm --filter web exec next typegen
pnpm --filter web exec tsc --noEmit --incremental false
pnpm --filter web exec vitest run --no-passWithNoTests --maxWorkers=2 src/modules/creative/outbound/ src/lib/db/migrations.test.ts src/lib/db/schema-parity-generation-guard.test.ts
```

Open one draft PR against main with Refs #15 and Refs #23. Return the head SHA, changed paths, PR URL, checks, evidence limits and blockers for `E.json`. Leave both generation modes disabled by default. No live provider, staging spend, production change or merge.
