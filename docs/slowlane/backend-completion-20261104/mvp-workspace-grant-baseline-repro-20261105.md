# Preserved-main missing-grant reproduction

- Source pin: `91d97a85` (`core.ts` and `app/api/identity/workspaces/route.ts` loaded from `git show 91d97a85:<path>`).
- Target: explicitly allocated `test_mvp_workspace_20261105`, role `backend_test`, OID `121742`, loopback `127.0.0.1:55484`.
- Method: temporarily swap only those two source files in the implementation worktree, run the copied actual-route test with `PILOT_IDENTITY_WORKSPACE_TEST_DATABASE_URL=postgresql://backend_test@127.0.0.1:55484/test_mvp_workspace_20261105`, restore both files through an EXIT trap.
- Result: Vitest `1 passed`. Actual default POST returned `200`; scoped SQL found exactly one workspace owned by the test actor and zero `billing_pilot_grants` and zero `billing_pilot_actor_slots` for it.
- The route test source is preserved beside this report. Its test has an explicit OID/role/address/port assertion and inserts only a random exact-owned actor/workspace fixture.
- This was a local pre-fix behavior reproduction, not current-source acceptance or browser/Clerk evidence.
