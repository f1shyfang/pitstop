# Unscheduled draft edit implementation

## Behavior

`PATCH /api/publishing/workspaces/:workspaceId/drafts/:draftId` accepts a strict request with a required caption, expected revision, and request key. Omitted media references normalize to `null`; non-null references are rejected as validation errors. The response is `{ id, state: "draft", revision }`.

The handler validates UUID path and body values before calling composition. Composition requires the current workspace member and enters the existing workspace mutation transaction. One application command then binds the actor, workspace, draft, expected revision, caption, command kind, and null media references into a durable receipt digest.

The command replays a matching receipt before inspecting current placement state. A fresh edit locks the placement and accepts only state `draft`, no approval, no automation, no reason, a supported saved-only payload, and no history in snapshots, reviews, jobs, retentions, attempts, operation headers, allowance reservations, settlements, or feed events. It updates the caption and revision with a CAS, preserves creation identity, then writes the existing state-only audit and exact response receipt in the same transaction.

Existing draft creation semantics remain unchanged. Editing does not create publication history, invoke Creative or providers, emit feed events, or alter review history.

## Verification

- Baseline red: the authenticated bound PATCH test failed because the route did not exist. Captured output is in `route-regression-red.log`.
- Focused Publishing regressions passed: 7 files, 74 tests. This includes the new bound-route PGlite tests, existing scheduling application tests, scheduling route tests, creation route integration, and route inventory.
- The new bound-route tests cover edit and durable replay, replay after a later revision, current membership before replay, actor-bound receipts, stale and foreign targets, strict request validation, all nine history tables, malformed stored state, audit failure rollback and retry, and actual review and PR67-style reschedule flows with before/after history equality.
- Native PostgreSQL concurrency cases passed: 3/3 against app command source hash `3bfcb6c6dd146049590fe513a8ff59298473eb6a7280fde6225bda1abb3f73e7`. The worker log is `/tmp/fastlane-draft-edit-native-20261104-provisional-current-source.log`.
- `next typegen` passed with a placeholder `DATABASE_URL=postgresql://localhost/test`; no database connection was made.
- `tsc --noEmit` passed.
- Scoped Biome check passed for all seven changed application, route, contract, and test files.

The full repository lint and integrated CI checks remain owned by the parent.
