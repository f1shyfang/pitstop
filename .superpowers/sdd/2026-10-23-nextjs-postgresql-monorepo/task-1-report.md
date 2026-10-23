# Task 1 report: Bootstrap the Reproducible Workspace

## Status

Completed on branch `MichaelF/nextjs-postgres-monorepo`. The repository already existed and was on the required branch, so `git init` was not rerun and no branch was created.

## Changes

- Added the pnpm 12.14.0 workspace, Node 24.22.1 engine requirement, lockfile, root quality scripts, and database command forwarding to the `@repo/web` package.
- Added the `@repo/web` Next.js App Router starter, strict TypeScript config, Node Vitest config, simple starter page/styles, and dependencies for Next.js/React, Drizzle, postgres, T3 Env, Zod, TypeScript, and Vitest.
- Added the `@repo/env` workspace package scaffold for the following task.
- Added Biome, lint-staged, Husky pre-commit hook, `.env.example`, `.gitignore`, and setup/verification documentation.
- Added the GitHub Actions workflow to install frozen dependencies and run lint, typecheck, test, then build with the specified Node/pnpm versions and build-time `DATABASE_URL`.
- Allowed esbuild install scripts in `pnpm-workspace.yaml`, as required by pnpm 12’s build approval policy.

## Verification

All Node/pnpm commands were run with `PATH="/opt/homebrew/opt/node@24/bin:$PATH"`. Initial version check: `node --version` returned `v24.22.1`; `pnpm --version` returned `12.14.0`.

- `pnpm install`: succeeded after approving esbuild’s install script; Husky prepare completed.
- `pnpm install --frozen-lockfile`: succeeded, confirming the lockfile is reproducible.
- `pnpm lint`: succeeded across the web and env packages.
- `pnpm typecheck`: succeeded across the web and env packages.
- `pnpm test`: succeeded. The app has no tests in this bootstrap task; Vitest is configured with `passWithNoTests` while discovering `src/**/*.test.ts`.
- `DATABASE_URL=postgres://postgres:postgres@localhost:5432/webapptemplate pnpm build`: succeeded; Next.js compiled and statically generated the starter routes.

## TDD evidence

No feature behavior or testable domain logic is introduced by this bootstrap task. The requested test runner is configured and the empty-workspace case was verified through the root test script. Domain and route behavior tests belong to follow-on tasks.

## Self-review and concerns

- Root database commands forward to `@repo/web`; the planned database task adds the matching package scripts.
- `@repo/env` currently has only its package scaffold and empty source entrypoint; its environment schema is the responsibility of the following task.
- The selected compatible dependency ranges resolved to current registry versions and are pinned by `pnpm-lock.yaml` for reproducible installs.
- No user changes outside the Task 1 files remain in the worktree.

## Commit

`chore: bootstrap nextjs workspace` (the final SHA is reported separately to the task coordinator).

## Follow-up fix report

Corrected the root `db:generate`, `db:migrate`, and `db:studio` filters to target `@repo/web`, where the approved plan places the Drizzle configuration and scripts. Updated the README to identify `@repo/web` as the provider. The follow-on database task can now add those package scripts without requiring a nonexistent `@repo/db` package.

Files changed: `package.json`, `README.md`, and this report.

Commands and results (using Node 24.22.1):

- `pnpm exec biome check package.json README.md`: passed with no diagnostics.
- `pnpm --filter @repo/web db:generate` and corresponding migrate/studio invocations were not run because those package scripts are deliberately added by the follow-on database task.
