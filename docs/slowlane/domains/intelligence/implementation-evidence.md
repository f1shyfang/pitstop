# Intelligence implementation evidence

Status: DRAFT implementation checkpoint; independent code review pending. Requested/accepted implementation route: `gpt-6-luna`, high. Backend identity/settings are not independently introspectable. This records the requested route only.

## Contract refresh

- Read the complete intelligence PRD, technical specification, implementation plan, inspection record and all independent review/disposition files.
- Read `apps/web/AGENTS.md` and the installed Next 16 App Router Route Handler guides under `apps/web/node_modules/next/dist/docs/` before coding.
- Read actual users schema/repository/route and Brand/Radar source. UI grant remains Brand `initialCompetitors`/`Competitors` and Radar branch only.
- Identity dependency checkpoint `e835c14e1433015b1683f87c53844107c62e0c2b` was inspected in the isolated integration worktree. Actual exports match the supplied target: `requireActor`, `withWorkspaceMutation`, `guardMutation`, `readJson`, `identityWorkspaces`, `users`, `requireServiceCapability` and `withServiceWorkspaceMutation`. Identity review remains pending; no Identity files are copied or modified in this branch.
- Intelligence runtime statically binds actual route handlers to Identity actor/workspace transaction and mutation-guard exports. Identity workspace row locking wraps commands; the intelligence workspace fence locks before business records. Identity `WorkspaceProvider` is present in its dependency snapshot but is not mounted in the shell. Root shell integration remains needed; no `app.tsx` or layout edits are included.
- PGlite 18.6 single-session test environment is coordinator supplied. Native Postgres initdb is blocked by UID0 sandbox; do not retry. Native multi-session behavior remains unverified.

## Implemented in this working tree

- `apps/web/src/modules/intelligence/infrastructure/schema.ts`: typed Drizzle schema for tenant workspace fence, competitors, ordered audiences, evidence revisions, insights/citations, durable research batches/memberships, scoped receipts, and invalidation outbox.
- `apps/web/src/modules/intelligence/infrastructure/migrations/0004_intelligence.sql`: domain-owned 0004 payload bound to the actual `identity_workspaces(id)` and `users(id)` tables. Root must register the payload and snapshot/journal. Same-workspace source/job/batch/receipt/outbox FKs, provider identity uniqueness and lifecycle constraints are included. Test-only parent table fixtures remain outside this production migration.
- `apps/web/src/modules/intelligence/domain/errors.ts`: bounded safe name and URL normalization; website input is never fetched.
- `apps/web/src/modules/intelligence/application/ports.ts`: trusted context port and fail-closed unconfigured default.
- `apps/web/src/modules/intelligence/application/commands.ts`: owner-only competitor command contract and keyed digest helper.
- `apps/web/src/modules/intelligence/infrastructure/drizzle-repository.ts`: caller-transaction SQL commands for tenant-scoped competitors, atomic stable-ID audience set swaps, manual evidence create/correction/redaction, source-cited manual insights, acceptance/archive/edit, safe receipt scrub, and invalidation enqueue.
- `apps/web/src/modules/intelligence/presentation/handlers.ts` and workspace API route files: authenticated handler factory bound through `getIntelligenceRuntime()` to Identity. Test handler injection is test-only. Radar/capabilities and internal worker/job service route bodies are still pending.
- `apps/web/src/modules/intelligence/infrastructure/providers/`: fixed-origin Meta Ad Library and Tavily transports, strict response validation, redirect denial, bounded timeout/response bytes, source-only Tavily mapping.
- Provider protocol primary reference checked during implementation: official Tavily Search API docs. Meta official Ad Library API surfaced endpoint/field parameters; API access eligibility and current version remain unverified. No live requests or credentials used.
- Local HTTP test service exercises the Tavily adapter's vendor-shaped contract via an injected transport; this is test evidence only.
- `apps/web/src/modules/intelligence/application/idempotency.ts` stores only whitelisted IDs, versions and outcomes, HMACs canonical key-order-independent JSON, checks scrubbed receipts before body digest, and requires association persistence when content sources are linked.
- `apps/web/src/modules/intelligence/infrastructure/database.integration.test.ts` requires `TEST_DATABASE_URL` and `INTELLIGENCE_TEST_DATABASE_CONFIRMED=1`, rejects Neon/production-like targets, creates a random isolated schema and removes it afterward. It never falls back to `DATABASE_URL`.

## Checks run

- In the isolated Identity integration worktree: `DATABASE_URL=postgres://placeholder:placeholder@127.0.0.1:1/placeholder pnpm --filter @repo/web typecheck` — passed against actual Identity module exports; the placeholder only satisfies Next type generation and was not contacted.
- In that worktree: `pnpm --filter @repo/web test` — passed: 21 tests across 8 files; the native-only PostgreSQL test skipped because `TEST_DATABASE_URL` was not explicitly configured.
- PGlite 18.6 run used explicit `TEST_DATABASE_URL=postgres://postgres:postgres@127.0.0.1:55433/postgres` and `INTELLIGENCE_TEST_DATABASE_CONFIRMED=1` within the server subprocess. It passed: the 0004 payload plus actual authenticated handler/repository operations verified competitor persistence/replay/conflicts, A/B workspace isolation, audience stable-ID rename swap/stale set version, evidence creation, citation acceptance, correction marking claims stale, and all-revision redaction with linked receipt scrubbing/outbox. This is single-session PostgreSQL 18.6 evidence; it does not verify native multi-session locks.
- `pnpm --filter @repo/web lint` — failed. Biome reported diagnostics in unowned `DESIGN.md` formatting and `<img>` use at `src/components/fastlane/brand.tsx` and `src/components/fastlane/ui.tsx`; it also reported module-owned formatting/import/regex/test assertion diagnostics in the draft files. The source files were Biome formatted and regex/import findings corrected afterward, but a final scoped lint run has not yet been performed. Do not describe the whole-repository lint as passing.
- Native PostgreSQL concurrency tests, production build, bound Next route-entrypoint tests, and live-provider tests have not run.

## Current blockers and acceptance status

- **Blocked:** Identity checkpoint review/integration and root migration registration/journal/snapshot remain pending. Runtime imports and role/transaction calls typecheck against the separate Identity dependency snapshot.
- **Blocked:** native multi-connection locking, role and cross-workspace integration tests; root owns native PG18 run.
- **Blocked:** Meta live configuration, current supported API version, permitted coverage, rights, country set and explicit page mappings; Tavily real account credentials and access; Billing quote/usage/reconciliation integration; durable scheduler; synthesis provider. Source search does not verify sentiment or trends.
- **Blocked:** Planning audience UI integration and consumer invalidation acknowledgements; no Strategy/shared client edits are authorized.
- **Not implemented yet:** durable research-job acceptance/claim/lease/commit/recovery, authenticated worker route/CLI, capabilities/Radar derivation, Billing reservation/reconciliation, invalidation delivery/consumer acknowledgements, Brand/Radar connector components, reusable audience UI, bound route tests and provider activation.

## Commands

No native multi-connection test, bound Next Route Handler test, actual UI interaction test, worker lifecycle test, or production build has run yet. Do not use `DATABASE_URL` as a test fallback; native target must be explicit `TEST_DATABASE_URL` and verified disposable.

Still incomplete: durable research acceptance/lease/commit/recovery and bounded internal worker/CLI; Billing settlement/reconciliation; Radar/capabilities derivation; invalidation delivery and consumer acknowledgement; assigned Brand/Radar Identity-hook connector plus provider-unmounted fallback; reusable audience UI for Planning; actual bound route tests with Identity membership; native multi-session tests; root migration integration and production build. Do not claim baseline acceptance or completion.
