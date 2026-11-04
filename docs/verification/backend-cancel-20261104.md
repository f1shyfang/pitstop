# Publishing pre-claim cancellation

## Policy

A current workspace member may cancel a placement only while its current revision is still `scheduled` and the matching `publish` job is provably unclaimed. The caller supplies a UUID request key, placement ID, and expected revision. A different payload under an already-used key conflicts; an identical payload returns its durable stored response after current workspace authorization succeeds.

The service locks the placement and every job attached to it inside `withWorkspaceMutation`, which already locks the workspace row before entering Publishing. Cancellation is allowed only when there is exactly one attached job, and it is a `publish` job in `ready` state with zero attempts, zero fence, no lease deadline, no effect marker, and matching placement revision and approved snapshot digest. This excludes claimed, leased, retried, legacy, effectful, and otherwise ambiguous delivery. The runner claim path takes the same workspace lock, so cancellation and claim serialize.

One transaction changes the placement to `cancelled`, marks the existing job terminal as `complete` with reason `cancelled_by_member` (the current SQL enum has no `cancelled` job status), releases the corresponding Creative distribution retention through its validated SQL-only release API, marks the matching Publishing review-retention row released if still active, stores the typed response in the workspace command table, and appends the placement audit event. Any failure rolls the whole transaction back. The immutable placement snapshot and review record remain intact. No provider deletion or remote cancellation is attempted or implied. Cancellation uses the SQL-only retention release API and remains available when private object storage configuration is absent; review and confirmation still require the full storage-backed Creative port.

A stale revision, foreign workspace ID, non-scheduled placement, missing/mismatched job, non-ready job, nonzero attempts, lease, effect marker, or snapshot mismatch conflicts without mutation. Cancel is unavailable after a claim, even if the lease later expires. This conservative rule avoids treating expired or partially observed delivery as safely reversible.

## Baseline evidence

- Worktree: `/Users/mf/dev/fastlane-cancel-20261104`.
- Branch/base: `MichaelF/publishing-cancel-20261104` at `c5ddf4479ee8b08655f4b414122f72750e20326b`.
- Node: `v24.22.2` from `/opt/homebrew/opt/node@24/bin/node`.
- Existing focused suite: 14 passed, 2 skipped across `scheduling.test.ts` and `scheduling.postgres.integration.test.ts`.
- The initial pnpm invocation unexpectedly performed workspace package downloads because dependencies were incomplete. It changed no package manifests or lockfile. Subsequent verification will invoke the local Vitest entry point directly.

## Verification

The regression gate failed against a detached temporary worktree at the assigned base before passing with the implementation. The base run had 10 failures because `service.cancel` and the composition cancellation export did not exist. Its full output is `/tmp/backend-cancel-20261104-base-regression.log`.

Focused implementation command:

```text
/opt/homebrew/opt/node@24/bin/node node_modules/vitest/vitest.mjs run src/modules/publishing/application/scheduling.test.ts src/modules/publishing/presentation/scheduling-cancel-route.test.ts src/modules/creative/infrastructure/distribution-media.test.ts
```

Result: **3 test files passed, 33 tests passed** on Node `v24.22.2`. Exact output is `/tmp/backend-cancel-20261104-focused-tests.log`. The added PGlite tests cover durable success/replay and changed-intent conflict, stale revision, foreign workspace scoping, claimed/expired lease, attempts, fence, effect marker, waiting/attention states, retention-release rollback, and storage-independent authenticated composition. HTTP tests cover strict body shape, handler input, and origin guard. PGlite is deterministic SQL coverage and does not prove native PostgreSQL lock contention.

Biome check on all changed source/test files completed with zero errors and two warnings on existing optional-chain patterns in `scheduling.ts` (account selection and confirmation expiry). No automatic changes were applied after formatting.

Next route types were generated with a placeholder URL on a closed local port, `DATABASE_URL=postgresql://127.0.0.1:1/backend_verification node node_modules/next/dist/bin/next typegen`; generation succeeded without contacting a database. Direct TypeScript check, `node node_modules/typescript/bin/tsc --noEmit`, then passed with no output. Native PostgreSQL cancellation-versus-claim coverage is assigned to the coordinator's parallel worker and remains pending its result.
