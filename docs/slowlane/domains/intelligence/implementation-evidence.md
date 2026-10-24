# Intelligence implementation evidence

Status: DRAFT implementation checkpoint; independent code review pending. Requested/accepted implementation route: `gpt-6-luna`, high. Backend identity/settings are not independently introspectable. This records the requested route only.

## Contract refresh

- Read the complete intelligence PRD, technical specification, implementation plan, inspection record and all independent review/disposition files.
- Read `apps/web/AGENTS.md` and the installed Next 16 App Router Route Handler guides under `apps/web/node_modules/next/dist/docs/` before coding.
- Read actual users schema/repository/route and Brand/Radar source. UI grant remains Brand `initialCompetitors`/`Competitors` and Radar branch only.
- Root reports the remote Identity runtime is not published. Local source also contains no Identity/workspace/shared DB exports. Exact target paths are retained as an integration requirement; no substitute Clerk auth, workspace store or local DB singleton is introduced.
- PGlite single-session test environment is coordinator supplied. Native Postgres initdb is blocked by UID0 sandbox; do not retry. No domain DB test has yet run.

## Implemented in this working tree

- `apps/web/src/modules/intelligence/infrastructure/schema.ts`: initial typed Drizzle schema for tenant workspace fence, competitors, ordered audiences, evidence revisions, insights/citations, durable research batches/memberships, scoped idempotency receipts, and invalidation outbox.
- `apps/web/src/modules/intelligence/infrastructure/migrations/0004_intelligence.sql`: domain-owned 0004 payload; root must register it and add actual Identity FKs after publishing physical table names.
- `apps/web/src/modules/intelligence/domain/errors.ts`: bounded safe name and URL normalization; website input is never fetched.
- `apps/web/src/modules/intelligence/application/ports.ts`: trusted context port and fail-closed unconfigured default.
- `apps/web/src/modules/intelligence/application/commands.ts`: owner-only competitor command contract and keyed digest helper.
- `apps/web/src/modules/intelligence/infrastructure/providers/`: fixed-origin Meta Ad Library and Tavily transports, strict response validation, redirect denial, bounded timeout/response bytes, source-only Tavily mapping.
- Provider protocol primary reference checked during implementation: official Tavily Search API docs. Meta official Ad Library API surfaced endpoint/field parameters; API access eligibility and current version remain unverified. No live requests or credentials used.
- Local HTTP test service exercises the Tavily adapter's vendor-shaped contract via an injected transport; this is test evidence only.
- `apps/web/src/modules/intelligence/application/idempotency.ts` defines atomic receipt execution behind a shared-workspace-fenced transaction port. It checks scrubbed receipts before digest comparison and records receipt source associations through the store contract. Test-only in-memory store verifies same-body replay, mismatched-body conflict, and both original/altered body retries after scrubbing; this is not database-backed receipt/redaction evidence yet.
- `apps/web/src/modules/intelligence/infrastructure/database.integration.test.ts` provides an opt-in native PostgreSQL migration/unique-constraint check. It requires both `TEST_DATABASE_URL` and `INTELLIGENCE_TEST_DATABASE_CONFIRMED=1`, rejects Neon/production-like targets and never falls back to `DATABASE_URL`.

## Checks run

- `DATABASE_URL=postgres://placeholder:placeholder@127.0.0.1:1/placeholder pnpm --filter @repo/web typecheck` — passed. The placeholder only satisfies Next type generation; it was not contacted.
- `pnpm --filter @repo/web test` — passed: 14 tests across 5 files, 1 PostgreSQL integration test skipped because no explicit disposable `TEST_DATABASE_URL` was configured.
- `pnpm --filter @repo/web lint` — failed. Biome reported diagnostics in unowned `DESIGN.md` formatting and `<img>` use at `src/components/fastlane/brand.tsx` and `src/components/fastlane/ui.tsx`; it also reported module-owned formatting/import/regex/test assertion diagnostics in the draft files. The source files were Biome formatted and regex/import findings corrected afterward, but a final scoped lint run has not yet been performed. Do not describe the whole-repository lint as passing.
- Native PostgreSQL tests, production build, route tests, and live-provider tests have not run.

## Current blockers and acceptance status

- **Blocked:** shared Identity runtime paths and exports, root migration registration/journal, owner/member transaction fence, authenticated API route composition and worker capability verifier. API/UI integration must fail closed until these are published and aligned.
- **Blocked:** native multi-connection locking, role and cross-workspace integration tests; root owns native PG18 run.
- **Blocked:** Meta live configuration, current supported API version, permitted coverage, rights, country set and explicit page mappings; Tavily real account credentials and access; Billing quote/usage/reconciliation integration; durable scheduler; synthesis provider. Source search does not verify sentiment or trends.
- **Blocked:** Planning audience UI integration and consumer invalidation acknowledgements; no Strategy/shared client edits are authorized.
- **Not implemented yet:** complete API handlers, persistent Drizzle repositories/transactional command set, durable worker/outbox lifecycle, Billing and downstream consumer adapters, assigned Brand/Radar UI integration and reusable audience components.

## Commands

No persistent-repository test, API/worker test, actual UI integration test, native multi-connection test, or production build has run yet. Do not use `DATABASE_URL` as a test fallback; native test target must be explicit `TEST_DATABASE_URL` and verified disposable.

Still incomplete: Drizzle repository and transaction-safe workspace fence implementation; complete source/insight mutation and redaction service (including actual receipt-source scrubbing and invalidation outbox); audience replace semantics; API routes and authenticated Identity wiring; durable job claim/lease/commit/recovery and bounded internal route/CLI; Billing reservation/reconciliation; Radar derivation and downstream consumer acknowledgement; Brand/Radar UI wiring and reusable audience client components. Do not claim baseline acceptance or completion.
