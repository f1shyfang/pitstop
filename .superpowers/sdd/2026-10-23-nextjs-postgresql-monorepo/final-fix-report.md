# Final review fix report

Date: 2026-10-23
Branch: `MichaelF/nextjs-postgres-monorepo`

## Changes

- `apps/web/src/modules/users/presentation/post-users.ts` trims the email string at the HTTP boundary before Zod validates it. A request containing ` Ada@Example.com ` now reaches the use case with `Ada@Example.com`; the existing use case normalizes it to lowercase before persistence.
- `apps/web/src/modules/users/presentation/post-users.test.ts` adds a real `Request`/`Response` adapter test for that exact padded mixed-case email. It verifies the `201` response and the trimmed value passed to the use case.
- `packages/env/src/server-env.ts` holds the shared PostgreSQL URL schema and injected validation helper. The URL protocol is restricted to `postgres:` or `postgresql:`.
- `packages/env/src/server.ts` now constructs the production T3 Env `env` export in the `@repo/env/server` entry point only. The tests import the independent injected validator rather than constructing production environment state.
- `packages/env/src/server.test.ts` adds rejection coverage for a syntactically valid HTTPS URL and imports the injected validator without importing the production ambient environment.

No application-layer direct `process.env` reads were added.

## RED/GREEN evidence

1. HTTP trim regression
   - RED command: `PATH="/opt/homebrew/opt/node@24/bin:$PATH" pnpm --filter @repo/web test -- post-users.test.ts`
   - RED result: failed the new test; expected status `201`, received `400` for `{ "email": " Ada@Example.com " }`.
   - GREEN command: same command after request-schema trim.
   - GREEN result: 2 test files, 7 tests passed.

2. PostgreSQL-only URL validation
   - RED command: `PATH="/opt/homebrew/opt/node@24/bin:$PATH" pnpm --filter @repo/env test -- server.test.ts`
   - RED result: failed the HTTPS URL rejection test because the validator accepted `https://example.com/database`.
   - GREEN command: same command after restricting the URL protocol.
   - GREEN result: 1 test file, 4 tests passed.

3. Ambient environment isolation
   - RED command: `DATABASE_URL="not-a-url" PATH="/opt/homebrew/opt/node@24/bin:$PATH" pnpm --filter @repo/env test -- server.test.ts`
   - RED result before refactor: suite loading failed with `Invalid environment variables` while importing `./server`; zero tests ran.
   - GREEN command: same command after tests switched to `./server-env`.
   - GREEN result: 1 test file, 4 tests passed even with malformed ambient `DATABASE_URL`.

## Verification

- Focused web adapter suite: passed, 2 files / 7 tests.
- Focused env suite: passed, 1 file / 4 tests, including with `DATABASE_URL="not-a-url"`.
- `git diff --check`: passed.
- Requested quality gate passed, in order, with Node 24 on PATH and the build URL set for the production build:
  - `pnpm lint`
  - `pnpm typecheck`
  - `pnpm test` — 3 files / 11 tests passed across the workspace.
  - `DATABASE_URL="postgres://test:test@localhost:5432/test" pnpm build` — Next.js production build succeeded, including TypeScript and static page generation.

## Changed files

- `.superpowers/sdd/2026-10-23-nextjs-postgresql-monorepo/final-fix-report.md`
- `apps/web/src/modules/users/presentation/post-users.test.ts`
- `apps/web/src/modules/users/presentation/post-users.ts`
- `packages/env/src/server-env.ts`
- `packages/env/src/server.test.ts`
- `packages/env/src/server.ts`

## Concerns

- Vitest prints an existing Vite config-loader warning about ESM syntax in `vitest.config.ts` being loaded as CommonJS. It did not affect test or build results and is unrelated to these fixes.
- Tests use the shared injected Zod schema directly; production startup continues to use T3 Env in `@repo/env/server` with that same schema.
