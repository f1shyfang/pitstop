# Task 2 Report: Framework-Free User Domain and Use Case

## Implementation

- Added the framework-free `User` and `UserRepository` contracts.
- Added `DuplicateUserEmailError` as a domain error.
- Added `CreateUserInput`, `CreateUserResult`, and `createUser`. The use case trims and lowercases email before calling the repository and lets repository errors propagate.
- Added two focused tests for email normalization/persistence and duplicate-email error propagation.

## TDD evidence

- RED: `PATH="/opt/homebrew/opt/node@24/bin:$PATH" pnpm --filter @repo/web test -- create-user.test.ts` exited `1`. Vitest reported that `../domain/errors` could not be found because the domain contracts did not yet exist; the suite had zero tests run.
- GREEN: after implementation, the same command exited `0`: 1 test file passed, 2 tests passed.

## Checks

All Node and pnpm commands used Node `v24.22.1` and pnpm `12.14.0`.

- `pnpm --filter @repo/web lint`: failed. Biome traversed generated `.next` output and reported thousands of diagnostics there (7,319 errors, 9,352 warnings, 360 infos); the output identified generated build manifests and other `.next` files. No lint changes were applied to generated output.
- `pnpm --filter @repo/web typecheck`: passed (`tsc --noEmit`, exit 0).
- `pnpm --filter @repo/web test`: passed (1 test file, 2 tests; exit 0). Vitest emitted a Vite config-loader warning about ESM syntax in `vitest.config.ts`.
- `pnpm --filter @repo/web exec biome check src/modules/users`: passed (5 files, exit 0).
- `git diff --check`: passed.
- Import review with `rg` found no references to Next.js, Drizzle, `postgres`, `@repo/env`, or environment modules in `apps/web/src/modules/users`.

## Files

- `apps/web/src/modules/users/domain/user.ts`
- `apps/web/src/modules/users/domain/user-repository.ts`
- `apps/web/src/modules/users/domain/errors.ts`
- `apps/web/src/modules/users/application/create-user.ts`
- `apps/web/src/modules/users/application/create-user.test.ts`

## Self-review and concerns

The domain and application layer only depend on each other through TypeScript contracts, with no framework or database imports. The only outstanding check concern is the package-wide lint command’s traversal of generated `.next` output; linting the task’s source files directly passes. No unrelated files were changed.

## Focused acceptance fix

The package lint finding was resolved by changing the shared `biome.json` include exclusion from `!.next` to `!**/.next`. This excludes generated `.next` directories at any workspace depth, including `apps/web/.next`.

Using `PATH="/opt/homebrew/opt/node@24/bin:$PATH"` for each command:

- `pnpm --filter @repo/web lint`: passed; Biome checked 13 files, exit 0.
- `pnpm --filter @repo/web typecheck`: passed; `tsc --noEmit`, exit 0.
- `pnpm --filter @repo/web test`: passed; 1 test file and 2 tests, exit 0. Vitest continues to emit the Vite config-loader ESM warning noted above.

The earlier lint failure and generated-output diagnostics above record the initial run; this focused fix resolves that acceptance issue.
